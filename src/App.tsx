import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { ControlTowerView } from './components/ControlTowerView';
import { IntegrationsView } from './components/IntegrationsView';
import {
  fetchAgencyPortfolio,
  AgencyPortfolioItem
} from './services/agencyPortfolioService';
import {
  getSavedMetaConfig,
  saveMetaConfig,
  fetchAllMultiBmAccounts,
  ADMIN_META_TOKEN
} from './services/metaDataEngine';
import { fetchBmConnections } from './services/bmRegistryService';
import {
  fetchUserMetaIntegration,
  saveUserMetaIntegration
} from './services/userIntegrationService';
import {
  consumeOAuthCallbackFromUrl,
  exchangeMetaOAuthCode
} from './services/metaOAuthService';
import { MetaConfig, MetaAdAccount, BmConnection, MetaSyncDiagnostics } from './types/meta';
import { LoginView } from './components/LoginView';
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

export function App() {
  // Auth Session State & Loading Guard
  const [session, setSession] = useState<any>(null);
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(true);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'gerenciador' | 'integracoes'>('gerenciador');
  const [metaConfig, setMetaConfig] = useState<MetaConfig>(getSavedMetaConfig());
  const [accounts, setAccounts] = useState<MetaAdAccount[]>([]);
  const [extraBms, setExtraBms] = useState<BmConnection[]>([]);
  const [accountTokenMap, setAccountTokenMap] = useState<Record<string, string>>({});
  const [syncDiagnostics, setSyncDiagnostics] = useState<MetaSyncDiagnostics | null>(null);
  const [isAccountsSyncing, setIsAccountsSyncing] = useState<boolean>(false);
  const [isIntegrationLoaded, setIsIntegrationLoaded] = useState<boolean>(false);
  const [oauthNotice, setOauthNotice] = useState<{
    type: 'loading' | 'success' | 'error';
    text: string;
  } | null>(null);
  const oauthInProgressRef = useRef<boolean>(false);
  const oauthProcessedCodeRef = useRef<string | null>(null);
  const syncSeqRef = useRef<number>(0);
  const syncMultiBmRef = useRef<
    (customBms?: BmConnection[], tokenOverride?: string) => Promise<any>
  >(async () => null);
  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    metaConfig.selectedAccountId || '1115861513053539'
  );

  // Carteira de clientes gerenciados (salva no Supabase agency_portfolio)
  const [portfolioItems, setPortfolioItems] = useState<AgencyPortfolioItem[]>([]);

  const loadPortfolio = useCallback(async (updatedItems?: AgencyPortfolioItem[]) => {
    if (Array.isArray(updatedItems)) {
      setPortfolioItems(updatedItems);
      return;
    }
    try {
      const items = await fetchAgencyPortfolio();
      if (items && items.length > 0) {
        setPortfolioItems(items);
      }
    } catch (e) {
      console.warn('Falha ao carregar carteira de clientes:', e);
    }
  }, []);

  const loadExtraBms = useCallback(async () => {
    try {
      const bms = await fetchBmConnections();
      setExtraBms(bms);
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

  // Carrega contas de anúncios em tempo real de todas as BMs (token principal / Facebook OAuth + BMs extras)
  const syncMultiBmAccounts = useCallback(
    async (customBms?: BmConnection[], tokenOverride?: string) => {
      const token = (tokenOverride ?? metaConfig.accessToken)?.trim() || ADMIN_META_TOKEN;
      if (!token) return null;

      const seq = ++syncSeqRef.current;
      const bmsToUse = customBms ?? extraBms;
      setIsAccountsSyncing(true);
      try {
        const result = await fetchAllMultiBmAccounts(token, bmsToUse);
        if (seq !== syncSeqRef.current) {
          return null;
        }
        setAccounts(result.accounts || []);
        setAccountTokenMap(result.accountTokenMap || {});
        setSyncDiagnostics(result.diagnostics || null);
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

  useEffect(() => {
    if (isAuthChecking || !session?.user?.id || !isIntegrationLoaded) return;
    if (oauthInProgressRef.current || new URLSearchParams(window.location.search).has('code')) {
      return;
    }
    syncMultiBmAccounts();
  }, [syncMultiBmAccounts, isAuthChecking, session?.user?.id, isIntegrationLoaded]);

  // Contas da carteira gerenciada ativa (enriquecidas com metadados de BM e pagamento da Meta)
  const managedAccounts = useMemo(() => {
    if (portfolioItems.length > 0) {
      return portfolioItems.map(p => {
        const match = accounts.find(a => a.id === p.account_id);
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

  // 1.b Load User Meta Integration (token + expiração 60d + perfil Facebook) from Supabase on Session
  useEffect(() => {
    if (!session?.user?.id) {
      setIsIntegrationLoaded(false);
      return;
    }
    // Se acabou de voltar do OAuth do Facebook, não sobrescreve com o token antigo
    if (oauthInProgressRef.current || new URLSearchParams(window.location.search).has('code')) {
      return;
    }

    let isMounted = true;
    fetchUserMetaIntegration(session.user.id, session.user.email)
      .then(record => {
        if (!isMounted || oauthInProgressRef.current || !record?.meta_access_token) return;
        setMetaConfig(prev => {
          if (
            prev.accessToken === record.meta_access_token &&
            prev.tokenExpiresAt === record.token_expires_at &&
            prev.fbUserName === record.fb_user_name &&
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
        setOauthNotice({
          type: 'loading',
          text: `Facebook conectado (${exchanged.fb_user?.name || 'Perfil'})! Carregando todas as suas BMs e contas...`
        });

        const syncRes = await syncMultiBmRef.current(undefined, exchanged.access_token);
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
    if (activeTab === 'integracoes' || accounts.length === 0) {
      syncMultiBmAccounts();
    }
    setCarteiraRefreshNonce(n => n + 1);
  }, [activeTab, accounts.length, syncMultiBmAccounts]);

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
    await supabase.auth.signOut().catch(() => {});
    setSession(null);
  }, []);

  const handleToggleSidebarCollapse = useCallback(() => {
    setIsSidebarCollapsed(prev => !prev);
  }, []);

  const handleTabChange = useCallback((tab: string) => {
    if (tab === 'gerenciador' || tab === 'integracoes') {
      setActiveTab(tab);
    }
  }, []);

  const handleMultiBmSynced = useCallback(
    (
      syncedAccounts: MetaAdAccount[],
      tokenMap: Record<string, string>,
      diagnostics?: MetaSyncDiagnostics | null
    ) => {
      setAccounts(syncedAccounts || []);
      setAccountTokenMap(tokenMap || {});
      if (diagnostics !== undefined) {
        setSyncDiagnostics(diagnostics);
      }
    },
    []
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

  // 3. Unauthenticated State Guard -> Render Login Screen
  if (!session) {
    return (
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
    );
  }

  // 4. Authenticated State -> Render Clean Control Tower Dashboard (Dark Sidebar + White Workspace)
  return (
    <div className="flex h-screen overflow-hidden bg-white text-zinc-900 font-sans selection:bg-brand-neon selection:text-black">
      <Sidebar
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        onLogout={handleLogout}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={handleToggleSidebarCollapse}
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
          onNavigateIntegrations={() => setActiveTab('integracoes')}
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
              onSyncStateChange={handleCarteiraSyncStateChange}
              onSyncComplete={handleCarteiraSyncComplete}
              onNavigateTab={handleTabChange}
            />
          )}

          {activeTab === 'integracoes' && (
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
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
