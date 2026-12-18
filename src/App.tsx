import React, { useState, useEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { ControlTowerView } from './components/ControlTowerView';
import {
  fetchAgencyPortfolio,
  getLocalAgencyPortfolioSync,
  AgencyPortfolioItem
} from './services/agencyPortfolioService';
import {
  getSavedMetaConfig,
  saveMetaConfig,
  ADMIN_META_TOKEN
} from './services/metaCore';
import { fetchBmConnections, getBmConnectionsSync } from './services/bmRegistryService';
import {
  fetchUserMetaIntegration,
  getLocalUserMetaIntegrationSync,
  saveUserMetaIntegration
} from './services/userIntegrationService';
import {
  consumeOAuthCallbackFromUrl,
  exchangeMetaOAuthCode
} from './services/metaOAuthService';
import { MetaConfig, MetaAdAccount, BmConnection, MetaSyncDiagnostics } from './types/meta';
import { supabase } from './lib/supabase';
import { Loader2 } from 'lucide-react';
import { DateRange } from './components/DateRangePicker';
import {
  DatePresetId,
  getTodayRange,
  getRangeByPreset,
  detectPresetForRange
} from './utils/timezone';
import { clearCarteiraCache } from './services/carteiraEngine';
import { getLocalAuthUser, clearLocalAuthUser } from './services/systemUsers';
import {
  resolveUserProfile,
  UserProfilePreferences
} from './services/userProfileService';
import { resolveUserAccess } from './services/userManagementService';

// Code-splitting: carrega telas secundárias sob demanda para abertura mais rápida da Torre de Controle
const IntegrationsView = React.lazy(() =>
  import('./components/IntegrationsView').then(m => ({ default: m.IntegrationsView }))
);
const UsersView = React.lazy(() =>
  import('./components/UsersView').then(m => ({ default: m.UsersView }))
);
const ProfileView = React.lazy(() =>
  import('./components/ProfileView').then(m => ({ default: m.ProfileView }))
);
const LoginView = React.lazy(() =>
  import('./components/LoginView').then(m => ({ default: m.LoginView }))
);

const ALL_META_ACCOUNTS_CACHE_KEY = 'dashtf_all_meta_accounts_cache_v2';
const ALL_META_ACCOUNTS_TTL_MS = 30 * 60 * 1000; // 30 minutos em localStorage (persiste entre abas)

interface CachedMultiBmPayload {
  signature: string;
  savedAt: number;
  accounts: MetaAdAccount[];
  accountTokenMap: Record<string, string>;
  diagnostics: MetaSyncDiagnostics | null;
}

function buildMultiBmCacheSignature(token: string, extraBms: BmConnection[]): string {
  const tokenTail = token ? `${token.slice(0, 8)}_${token.slice(-6)}_${token.length}` : 'none';
  const bmSig = extraBms.map(b => `${b.id}:${b.bm_id}`).sort().join(',');
  return `${tokenTail}::${bmSig}`;
}

function readCachedMultiBm(signature: string): CachedMultiBmPayload | null {
  try {
    const raw = localStorage.getItem(ALL_META_ACCOUNTS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedMultiBmPayload;
    if (!parsed || parsed.signature !== signature) return null;
    if (Date.now() - parsed.savedAt >= ALL_META_ACCOUNTS_TTL_MS) return null;
    if (!Array.isArray(parsed.accounts) || parsed.accounts.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedMultiBm(payload: CachedMultiBmPayload): void {
  try {
    localStorage.setItem(ALL_META_ACCOUNTS_CACHE_KEY, JSON.stringify(payload));
  } catch {}
}

function clearCachedMultiBm(): void {
  try {
    localStorage.removeItem(ALL_META_ACCOUNTS_CACHE_KEY);
  } catch {}
}

function buildInitialAuthAndMetaState(): {
  session: any;
  isAuthChecking: boolean;
  metaConfig: MetaConfig;
  isIntegrationLoaded: boolean;
} {
  const baseConfig = getSavedMetaConfig();
  const localUser = getLocalAuthUser();
  if (!localUser) {
    return {
      session: null,
      isAuthChecking: true,
      metaConfig: baseConfig,
      isIntegrationLoaded: false
    };
  }

  const localIntegration = getLocalUserMetaIntegrationSync(localUser.id);
  const metaConfig: MetaConfig = localIntegration?.meta_access_token
    ? {
        ...baseConfig,
        accessToken: localIntegration.meta_access_token,
        isConnected: true,
        tokenSource: localIntegration.token_source || 'manual_token',
        tokenExpiresAt: localIntegration.token_expires_at ?? null,
        fbUserId: localIntegration.fb_user_id ?? null,
        fbUserName: localIntegration.fb_user_name ?? null,
        fbAvatarUrl: localIntegration.fb_avatar_url ?? null
      }
    : baseConfig;

  return {
    session: {
      user: localUser,
      access_token: 'system_authenticated'
    },
    isAuthChecking: false,
    metaConfig,
    isIntegrationLoaded: Boolean(localIntegration?.meta_access_token)
  };
}

export function App() {
  // Hidratação síncrona 0ms (sem flash de tela de carregamento e sem duplo disparo no boot)
  const initialBoot = useMemo(() => buildInitialAuthAndMetaState(), []);
  const [session, setSession] = useState<any>(initialBoot.session);
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(initialBoot.isAuthChecking);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'gerenciador' | 'integracoes' | 'usuarios' | 'perfil'>('gerenciador');
  const userAccess = useMemo(() => resolveUserAccess(session), [session]);
  const [userProfile, setUserProfile] = useState<UserProfilePreferences>(() =>
    resolveUserProfile(initialBoot.session)
  );
  const [metaConfig, setMetaConfig] = useState<MetaConfig>(initialBoot.metaConfig);
  const [accounts, setAccounts] = useState<MetaAdAccount[]>([]);
  const [extraBms, setExtraBms] = useState<BmConnection[]>(() => getBmConnectionsSync());
  const [accountTokenMap, setAccountTokenMap] = useState<Record<string, string>>({});
  const [syncDiagnostics, setSyncDiagnostics] = useState<MetaSyncDiagnostics | null>(null);
  const [isAccountsSyncing, setIsAccountsSyncing] = useState<boolean>(false);
  const [isIntegrationLoaded, setIsIntegrationLoaded] = useState<boolean>(
    initialBoot.isIntegrationLoaded
  );
  const [oauthNotice, setOauthNotice] = useState<{
    type: 'loading' | 'success' | 'error';
    text: string;
  } | null>(null);
  const oauthInProgressRef = useRef<boolean>(false);
  const oauthProcessedCodeRef = useRef<string | null>(null);
  const syncSeqRef = useRef<number>(0);
  const syncMultiBmRef = useRef<
    (customBms?: BmConnection[], tokenOverride?: string, force?: boolean) => Promise<any>
  >(async () => null);
  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    metaConfig.selectedAccountId || '1115861513053539'
  );

  // Carteira de clientes gerenciados (hidratação síncrona 0ms via cache local + atualização do Supabase)
  const initialLocalPortfolio = useMemo(() => getLocalAgencyPortfolioSync(), []);
  const [portfolioItems, setPortfolioItems] = useState<AgencyPortfolioItem[]>(initialLocalPortfolio);
  const [isPortfolioLoaded, setIsPortfolioLoaded] = useState<boolean>(
    initialLocalPortfolio.length > 0
  );

  const loadPortfolio = useCallback(async (updatedItems?: AgencyPortfolioItem[]) => {
    if (Array.isArray(updatedItems)) {
      setPortfolioItems(updatedItems);
      setIsPortfolioLoaded(true);
      return;
    }
    try {
      const items = await fetchAgencyPortfolio();
      if (items && items.length > 0) {
        setPortfolioItems(prev => {
          const prevSig = prev.map(i => `${i.account_id}:${i.account_name}`).join('|');
          const nextSig = items.map(i => `${i.account_id}:${i.account_name}`).join('|');
          return prevSig === nextSig ? prev : items;
        });
      }
    } catch (e) {
      console.warn('Falha ao carregar carteira de clientes:', e);
    } finally {
      setIsPortfolioLoaded(true);
    }
  }, []);

  const loadExtraBms = useCallback(async () => {
    try {
      const bms = await fetchBmConnections();
      setExtraBms(prev => {
        const prevSig = prev.map(b => `${b.id}:${b.bm_id}:${b.access_token}`).join('|');
        const nextSig = bms.map(b => `${b.id}:${b.bm_id}:${b.access_token}`).join('|');
        return prevSig === nextSig ? prev : bms;
      });
      return bms;
    } catch (e) {
      console.warn('Falha ao carregar BMs adicionais:', e);
      return [];
    }
  }, []);

  useEffect(() => {
    loadPortfolio();
    loadExtraBms();
  }, [loadPortfolio, loadExtraBms]);

  // Carrega contas de anúncios de todas as BMs com cache de 15 min (evita 90+ chamadas redundantes ao abrir Torre de Controle)
  const syncMultiBmAccounts = useCallback(
    async (customBms?: BmConnection[], tokenOverride?: string, force = false) => {
      const token = (tokenOverride ?? metaConfig.accessToken)?.trim() || ADMIN_META_TOKEN;
      if (!token) return null;

      const bmsToUse = customBms ?? extraBms;
      const cacheSig = buildMultiBmCacheSignature(token, bmsToUse);

      if (!force) {
        const cached = readCachedMultiBm(cacheSig);
        if (cached) {
          setAccounts(cached.accounts);
          setAccountTokenMap(cached.accountTokenMap);
          setSyncDiagnostics(cached.diagnostics);
          return {
            accounts: cached.accounts,
            accountTokenMap: cached.accountTokenMap,
            diagnostics: cached.diagnostics,
            businesses: []
          };
        }
      }

      const seq = ++syncSeqRef.current;
      setIsAccountsSyncing(true);
      try {
        // Code-splitting dinâmico: carrega metaDataEngine (95 kB + axios) sob demanda apenas ao varrer Multi-BM
        const { fetchAllMultiBmAccounts } = await import('./services/metaDataEngine');
        const result = await fetchAllMultiBmAccounts(token, bmsToUse);
        if (seq !== syncSeqRef.current) {
          return null;
        }
        const syncedAccounts = result.accounts || [];
        const syncedTokenMap = result.accountTokenMap || {};
        const syncedDiag = result.diagnostics || null;
        setAccounts(syncedAccounts);
        setAccountTokenMap(syncedTokenMap);
        setSyncDiagnostics(syncedDiag);

        if (syncedAccounts.length > 0) {
          writeCachedMultiBm({
            signature: cacheSig,
            savedAt: Date.now(),
            accounts: syncedAccounts,
            accountTokenMap: syncedTokenMap,
            diagnostics: syncedDiag
          });
        }

        if (result.diagnostics?.grantedPermissions?.length) {
          setMetaConfig(prev => {
            const prevKey = (prev.grantedPermissions || []).join(',');
            const nextKey = result.diagnostics.grantedPermissions.join(',');
            if (prevKey === nextKey) return prev;
            return { ...prev, grantedPermissions: result.diagnostics.grantedPermissions };
          });
        }
        return result;
      } catch (err) {
        console.warn('Falha ao sincronizar contas Multi-BM:', err);
        return null;
      } finally {
        if (seq === syncSeqRef.current) {
          setIsAccountsSyncing(false);
        }
      }
    },
    [metaConfig.accessToken, extraBms]
  );

  useEffect(() => {
    syncMultiBmRef.current = syncMultiBmAccounts;
  }, [syncMultiBmAccounts]);

  // Varredura completa das 40+ BMs / 291 contas só roda para admins na aba BMs & Clientes ou se a carteira estiver vazia
  useEffect(() => {
    if (isAuthChecking || !session?.user?.id || !isIntegrationLoaded) return;
    if (!userAccess.isAdmin) return;
    if (oauthInProgressRef.current || new URLSearchParams(window.location.search).has('code')) {
      return;
    }
    const needsFullCatalog =
      activeTab === 'integracoes' || (isPortfolioLoaded && portfolioItems.length === 0);
    if (!needsFullCatalog) return;
    if (accounts.length > 0) return;

    syncMultiBmAccounts();
  }, [
    syncMultiBmAccounts,
    isAuthChecking,
    session?.user?.id,
    isIntegrationLoaded,
    userAccess.isAdmin,
    activeTab,
    isPortfolioLoaded,
    portfolioItems.length,
    accounts.length
  ]);

  // Contas da carteira gerenciada ativa (lookup O(1) via Map)
  const managedAccounts = useMemo(() => {
    if (portfolioItems.length > 0) {
      const accById = new Map<string, MetaAdAccount>();
      accounts.forEach(a => accById.set(a.id, a));
      return portfolioItems.map(p => {
        const match = accById.get(p.account_id);
        return (
          match || {
            id: p.account_id,
            raw_id: `act_${p.account_id}`,
            name: p.account_name,
            account_status: 1,
            currency: 'BRL',
            timezone_name: 'America/Sao_Paulo'
          }
        );
      });
    }
    return accounts;
  }, [portfolioItems, accounts]);

  useEffect(() => {
    if (managedAccounts.length > 0 && !managedAccounts.some(a => a.id === selectedAccountId)) {
      setSelectedAccountId(managedAccounts[0].id);
    }
  }, [managedAccounts, selectedAccountId]);

  const selectedAccObj = managedAccounts.find(a => a.id === selectedAccountId);
  const accountTimezone = selectedAccObj?.timezone_name || 'America/Sao_Paulo';

  // Visão "Hoje" como padrão inicial (com persistência por preset para não congelar datas antigas)
  const [dateRange, setDateRange] = useState<DateRange>(() => {
    try {
      const saved = localStorage.getItem('dashtf_date_range_pref_v2');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.presetId) {
          return getRangeByPreset(parsed.presetId as DatePresetId, accountTimezone);
        }
        if (parsed?.startDate && parsed?.endDate) {
          return parsed;
        }
      }
    } catch {}
    return getTodayRange(accountTimezone);
  });

  const handleDateRangeChange = useCallback(
    (newRange: DateRange) => {
      const detectedPreset =
        newRange.presetId !== undefined
          ? newRange.presetId
          : detectPresetForRange(newRange.startDate, newRange.endDate, accountTimezone);
      const normalizedRange: DateRange = { ...newRange, presetId: detectedPreset };
      setDateRange(normalizedRange);
      try {
        localStorage.setItem(
          'dashtf_date_range_pref_v2',
          JSON.stringify(
            detectedPreset
              ? { presetId: detectedPreset }
              : {
                  startDate: normalizedRange.startDate,
                  endDate: normalizedRange.endDate,
                  label: normalizedRange.label
                }
          )
        );
      } catch {}
    },
    [accountTimezone]
  );

  const [carteiraRefreshNonce, setCarteiraRefreshNonce] = useState<number>(0);
  const [isCarteiraSyncing, setIsCarteiraSyncing] = useState<boolean>(false);
  const [syncProgress, setSyncProgress] = useState<{ done: number; total: number } | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [lastUpdatedTime, setLastUpdatedTime] = useState<string>(new Date().toLocaleString('pt-BR'));

  // 1. Check Supabase Auth Session and System User Session Persistence on App Mount
  useEffect(() => {
    const localUser = getLocalAuthUser();
    if (localUser) {
      setSession({
        user: localUser,
        access_token: 'system_authenticated'
      });
      setIsAuthChecking(false);
    }

    supabase.auth.getSession().then(({ data: { session: initialSession } }) => {
      if (initialSession) {
        setSession(initialSession);
      } else {
        const currentLocal = getLocalAuthUser();
        if (currentLocal) {
          setSession({
            user: currentLocal,
            access_token: 'system_authenticated'
          });
        }
      }
      setIsAuthChecking(false);
    });

    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      if (currentSession) {
        setSession(currentSession);
      } else {
        const currentLocal = getLocalAuthUser();
        if (currentLocal) {
          setSession({
            user: currentLocal,
            access_token: 'system_authenticated'
          });
        } else {
          setSession(null);
        }
      }
      setIsAuthChecking(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  // 1.b Load User Meta Integration (hidratação 0ms via cache local + sincronização em background no Supabase)
  useEffect(() => {
    if (!session?.user?.id) {
      setIsIntegrationLoaded(false);
      return;
    }
    // Se acabou de voltar do OAuth do Facebook, não sobrescreve com o token antigo
    if (oauthInProgressRef.current || new URLSearchParams(window.location.search).has('code')) {
      return;
    }

    const applyIntegrationRecord = (record: any) => {
      if (!record?.meta_access_token) return;
      setMetaConfig(prev => {
        if (
          prev.accessToken === record.meta_access_token &&
          prev.tokenExpiresAt === (record.token_expires_at ?? null) &&
          prev.fbUserName === (record.fb_user_name ?? null) &&
          prev.tokenSource === (record.token_source || 'manual_token') &&
          prev.isConnected
        ) {
          return prev;
        }
        return {
          ...prev,
          accessToken: record.meta_access_token,
          isConnected: true,
          tokenSource: record.token_source || 'manual_token',
          tokenExpiresAt: record.token_expires_at ?? null,
          fbUserId: record.fb_user_id ?? null,
          fbUserName: record.fb_user_name ?? null,
          fbAvatarUrl: record.fb_avatar_url ?? null
        };
      });
    };

    // Hidratação instantânea (0ms) com o token local enquanto o Supabase revalida em segundo plano
    const localCached = getLocalUserMetaIntegrationSync(session.user.id);
    if (localCached?.meta_access_token) {
      applyIntegrationRecord(localCached);
      setIsIntegrationLoaded(true);
    }

    let isMounted = true;
    fetchUserMetaIntegration(session.user.id, session.user.email)
      .then(record => {
        if (!isMounted || oauthInProgressRef.current || !record?.meta_access_token) return;
        applyIntegrationRecord(record);
      })
      .catch(err => {
        console.error('Falha ao sincronizar integração Meta:', err);
      })
      .finally(() => {
        if (isMounted) {
          setIsIntegrationLoaded(true);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [session?.user?.id, session?.user?.email]);

  // 1.c Processa o retorno do Login com Facebook (?code=...&state=...)
  // Não usa cleanup `cancelled` dependente de syncMultiBmAccounts para nunca abortar a troca em voo
  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId) return;

    const callback = consumeOAuthCallbackFromUrl();
    if (callback.type === 'none') return;

    setActiveTab('integracoes');

    if (callback.type === 'error') {
      setOauthNotice({ type: 'error', text: callback.message });
      return;
    }

    if (oauthProcessedCodeRef.current === callback.code) return;
    oauthProcessedCodeRef.current = callback.code;
    oauthInProgressRef.current = true;

    setOauthNotice({
      type: 'loading',
      text: 'Conectando seu perfil do Facebook e gerando token de 60 dias...'
    });

    (async () => {
      try {
        const exchanged = await exchangeMetaOAuthCode(callback.code);

        await saveUserMetaIntegration(userId, {
          meta_access_token: exchanged.access_token,
          token_source: 'facebook_oauth',
          token_expires_at: exchanged.expires_at,
          fb_user_id: exchanged.fb_user?.id ?? null,
          fb_user_name: exchanged.fb_user?.name ?? null,
          fb_avatar_url: exchanged.fb_user?.avatar_url ?? null
        });

        const nowStr = new Date().toLocaleString('pt-BR');
        setMetaConfig(prev => ({
          ...prev,
          accessToken: exchanged.access_token,
          isConnected: true,
          tokenSource: 'facebook_oauth',
          tokenExpiresAt: exchanged.expires_at,
          fbUserId: exchanged.fb_user?.id ?? null,
          fbUserName: exchanged.fb_user?.name ?? null,
          fbAvatarUrl: exchanged.fb_user?.avatar_url ?? null,
          grantedPermissions: exchanged.granted_permissions || [],
          lastSyncedAt: nowStr,
          lastValidationAt: nowStr
        }));
        setIsIntegrationLoaded(true);

        clearCarteiraCache();
        clearCachedMultiBm();
        setOauthNotice({
          type: 'loading',
          text: `Facebook conectado (${exchanged.fb_user?.name || 'Perfil'})! Carregando todas as suas BMs e contas...`
        });

        const syncRes = await syncMultiBmRef.current(undefined, exchanged.access_token, true);
        const totalAccs = syncRes?.accounts?.length ?? 0;
        const totalBms = syncRes?.businesses?.length ?? 0;
        const daysValid = Math.max(1, Math.round((exchanged.expires_in || 5184000) / 86400));
        const diagWarnings: string[] = syncRes?.diagnostics?.warnings || [];

        if (totalAccs === 0 || diagWarnings.length > 0) {
          setOauthNotice({
            type: totalAccs > 0 ? 'success' : 'error',
            text:
              totalAccs > 0
                ? `Conectado (${exchanged.fb_user?.name || 'Perfil'})! ${totalAccs} conta(s) em ${totalBms} BM(s) carregadas (~${daysValid} dias). Aviso: ${diagWarnings[0]}`
                : `Facebook conectado (${exchanged.fb_user?.name || 'Perfil'}), mas 0 contas foram retornadas. ${diagWarnings[0] || 'Verifique se concedeu ads_read e business_management.'}`
          });
        } else {
          setOauthNotice({
            type: 'success',
            text: `Conectado com Facebook (${exchanged.fb_user?.name || 'Perfil'})! ${totalAccs} conta(s) encontradas em ${totalBms} BM(s). Token válido por ~${daysValid} dias.`
          });
        }
      } catch (err: any) {
        setOauthNotice({
          type: 'error',
          text: err?.message || 'Erro ao concluir conexão com o Facebook.'
        });
      } finally {
        oauthInProgressRef.current = false;
      }
    })();
  }, [session?.user?.id]);

  // Midnight Reactivity Check: Auto-advance rolling date presets when account timezone crosses midnight
  useEffect(() => {
    const interval = setInterval(() => {
      setDateRange(prev => {
        const activePreset =
          prev.presetId || detectPresetForRange(prev.startDate, prev.endDate, accountTimezone);
        if (!activePreset) return prev;
        const fresh = getRangeByPreset(activePreset, accountTimezone);
        if (fresh.startDate !== prev.startDate || fresh.endDate !== prev.endDate) {
          return fresh;
        }
        return prev;
      });
    }, 30000);

    return () => clearInterval(interval);
  }, [accountTimezone]);

  const handleSelectAccount = useCallback(
    (accId: string) => {
      const accObj = accounts.find(a => a.id === accId);
      setMetaConfig(prev => {
        const updatedConfig: MetaConfig = {
          ...prev,
          selectedAccountId: accId,
          accountName: accObj ? accObj.name : prev.accountName
        };
        saveMetaConfig(updatedConfig);
        return updatedConfig;
      });
      setSelectedAccountId(accId);
    },
    [accounts]
  );

  const handleGlobalForceRefresh = useCallback(() => {
    clearCarteiraCache();
    if (activeTab === 'integracoes' || portfolioItems.length === 0) {
      clearCachedMultiBm();
      syncMultiBmAccounts(undefined, undefined, true);
    }
    setCarteiraRefreshNonce(n => n + 1);
  }, [activeTab, portfolioItems.length, syncMultiBmAccounts]);

  const handleCarteiraSyncStateChange = useCallback(
    (loading: boolean, progress?: { done: number; total: number } | null) => {
      setIsCarteiraSyncing(loading);
      setSyncProgress(progress ?? null);
    },
    []
  );

  const handleCarteiraSyncComplete = useCallback(() => {
    setLastUpdatedTime(new Date().toLocaleString('pt-BR'));
  }, []);

  const handleLogout = useCallback(async () => {
    clearLocalAuthUser();
    try {
      localStorage.removeItem('dashtf_selected_manager_v1');
    } catch {}
    clearCarteiraCache();
    clearCachedMultiBm();
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    setMetaConfig(getSavedMetaConfig());
    setAccounts([]);
    setAccountTokenMap({});
    setIsIntegrationLoaded(false);
    setActiveTab('gerenciador');
    setSession(null);
  }, []);

  const handleToggleSidebarCollapse = useCallback(() => {
    setIsSidebarCollapsed(prev => !prev);
  }, []);

  useEffect(() => {
    setUserProfile(resolveUserProfile(session));
  }, [session?.user?.id, session?.user?.email, session?.user?.user_metadata, session?.user?.app_metadata]);

  // Guarda de permissão: gestores só podem acessar Torre de Controle e Perfil
  useEffect(() => {
    if (session && !userAccess.isAdmin && (activeTab === 'integracoes' || activeTab === 'usuarios')) {
      setActiveTab('gerenciador');
    }
  }, [session, userAccess.isAdmin, activeTab]);

  const handleTabChange = useCallback(
    (tab: string) => {
      if (!userAccess.isAdmin && (tab === 'integracoes' || tab === 'usuarios')) {
        setActiveTab('gerenciador');
        return;
      }
      if (tab === 'gerenciador' || tab === 'integracoes' || tab === 'usuarios' || tab === 'perfil') {
        setActiveTab(tab);
      }
    },
    [userAccess.isAdmin]
  );

  const handlePrefetchIntegrations = useCallback(() => {
    import('./components/IntegrationsView').catch(() => {});
  }, []);

  const handlePrefetchUsers = useCallback(() => {
    import('./components/UsersView').catch(() => {});
  }, []);

  const handlePrefetchProfile = useCallback(() => {
    import('./components/ProfileView').catch(() => {});
  }, []);

  const handleMultiBmSynced = useCallback(
    (
      syncedAccounts: MetaAdAccount[],
      tokenMap: Record<string, string>,
      diagnostics?: MetaSyncDiagnostics | null
    ) => {
      const list = syncedAccounts || [];
      const map = tokenMap || {};
      setAccounts(list);
      setAccountTokenMap(map);
      if (diagnostics !== undefined) {
        setSyncDiagnostics(diagnostics);
      }
      if (list.length > 0) {
        const token = metaConfig.accessToken?.trim() || ADMIN_META_TOKEN;
        writeCachedMultiBm({
          signature: buildMultiBmCacheSignature(token, extraBms),
          savedAt: Date.now(),
          accounts: list,
          accountTokenMap: map,
          diagnostics: diagnostics ?? null
        });
      }
    },
    [metaConfig.accessToken, extraBms]
  );

  // 2. Initial Auth Session Checking Splash Guard
  if (isAuthChecking) {
    return (
      <div className="min-h-screen bg-brand-bg flex items-center justify-center text-white select-none">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 text-brand-neon animate-spin" />
          <span className="text-xs text-zinc-400 font-semibold tracking-wide">
            Verificando autenticação no Supabase...
          </span>
        </div>
      </div>
    );
  }

  // 3. Unauthenticated State Guard -> Render Login Screen (lazy-loaded)
  if (!session) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-brand-bg flex items-center justify-center text-white select-none">
            <Loader2 className="w-8 h-8 text-brand-neon animate-spin" />
          </div>
        }
      >
        <LoginView
          onLoginSuccess={() => {
            const currentLocal = getLocalAuthUser();
            if (currentLocal) {
              setSession({
                user: currentLocal,
                access_token: 'system_authenticated'
              });
            } else {
              supabase.auth.getSession().then(({ data: { session: newSession } }) => {
                setSession(newSession);
              });
            }
          }}
        />
      </Suspense>
    );
  }

  // 4. Authenticated State -> Render Clean Control Tower Dashboard (Dark Sidebar + White Workspace)
  return (
    <div className="flex h-screen overflow-hidden bg-white text-zinc-900 font-sans selection:bg-brand-neon selection:text-black">
      <Sidebar
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        isAdmin={userAccess.isAdmin}
        onLogout={handleLogout}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={handleToggleSidebarCollapse}
        onPrefetchIntegrations={handlePrefetchIntegrations}
        onPrefetchUsers={handlePrefetchUsers}
        onPrefetchProfile={handlePrefetchProfile}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto bg-white">
        <Header
          activeTab={activeTab}
          metaConfig={metaConfig}
          accounts={managedAccounts}
          selectedAccountId={selectedAccountId}
          setSelectedAccountId={handleSelectAccount}
          dateRange={dateRange}
          setDateRange={handleDateRangeChange}
          onRefresh={handleGlobalForceRefresh}
          isLoading={isCarteiraSyncing}
          syncProgress={syncProgress}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          onOpenDebug={() => {}}
          lastUpdatedTime={lastUpdatedTime}
          session={session}
          isAdmin={userAccess.isAdmin}
          userProfile={userProfile}
          onNavigateIntegrations={userAccess.isAdmin ? () => setActiveTab('integracoes') : undefined}
          onNavigateProfile={() => setActiveTab('perfil')}
        />

        <main className="flex-1 pb-12">
          {activeTab === 'gerenciador' && (
            <ControlTowerView
              accounts={isIntegrationLoaded ? managedAccounts : []}
              metaConfig={metaConfig}
              dateRange={dateRange}
              extraBms={extraBms}
              accountTokenMap={accountTokenMap}
              refreshNonce={carteiraRefreshNonce}
              isManagerRestricted={!userAccess.isAdmin}
              lockedManagerName={userAccess.isAdmin ? null : userAccess.assignedManagerName}
              onSyncStateChange={handleCarteiraSyncStateChange}
              onSyncComplete={handleCarteiraSyncComplete}
              onNavigateTab={userAccess.isAdmin ? handleTabChange : undefined}
            />
          )}

          {activeTab === 'integracoes' && userAccess.isAdmin && (
            <Suspense
              fallback={
                <div className="py-24 flex flex-col items-center justify-center gap-3 text-zinc-500">
                  <Loader2 className="w-7 h-7 text-zinc-900 animate-spin" />
                  <span className="text-xs font-semibold">Carregando BMs & Clientes...</span>
                </div>
              }
            >
              <IntegrationsView
                session={session}
                metaConfig={metaConfig}
                setMetaConfig={setMetaConfig}
                accounts={accounts}
                setAccounts={setAccounts}
                extraBms={extraBms}
                syncDiagnostics={syncDiagnostics}
                isAccountsSyncing={isAccountsSyncing}
                onMultiBmSynced={handleMultiBmSynced}
                onRefreshData={handleGlobalForceRefresh}
                onPortfolioUpdated={loadPortfolio}
                oauthNotice={oauthNotice}
                onClearOAuthNotice={() => setOauthNotice(null)}
              />
            </Suspense>
          )}

          {activeTab === 'usuarios' && userAccess.isAdmin && (
            <Suspense
              fallback={
                <div className="py-24 flex flex-col items-center justify-center gap-3 text-zinc-500">
                  <Loader2 className="w-7 h-7 text-zinc-900 animate-spin" />
                  <span className="text-xs font-semibold">Carregando Usuários...</span>
                </div>
              }
            >
              <UsersView currentUserId={session?.user?.id} onRelogin={handleLogout} />
            </Suspense>
          )}

          {activeTab === 'perfil' && (
            <Suspense
              fallback={
                <div className="py-24 flex flex-col items-center justify-center gap-3 text-zinc-500">
                  <Loader2 className="w-7 h-7 text-zinc-900 animate-spin" />
                  <span className="text-xs font-semibold">Carregando Perfil...</span>
                </div>
              }
            >
              <ProfileView
                session={session}
                metaConfig={metaConfig}
                profile={userProfile}
                onProfileUpdated={setUserProfile}
              />
            </Suspense>
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
