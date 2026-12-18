import React, { useEffect, useState } from 'react';
import { RefreshCw, AlertTriangle } from 'lucide-react';
import { DateRangePicker, DateRange } from './DateRangePicker';
import { MetaAdAccount, MetaConfig } from '../types/meta';
import { getTokenExpirationInfo } from '../services/metaOAuthService';
import {
  getAvatarPreset,
  resolveUserProfile,
  UserProfilePreferences
} from '../services/userProfileService';

interface HeaderProps {
  activeTab: string;
  metaConfig: MetaConfig;
  accounts: MetaAdAccount[];
  selectedAccountId: string;
  setSelectedAccountId: (id: string) => void;
  dateRange: DateRange;
  setDateRange: (range: DateRange) => void;
  onRefresh: () => void;
  isLoading: boolean;
  syncProgress?: { done: number; total: number } | null;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  onOpenDebug: () => void;
  lastUpdatedTime?: string;
  session?: any;
  isAdmin?: boolean;
  userProfile?: UserProfilePreferences;
  onNavigateIntegrations?: () => void;
  onNavigateProfile?: () => void;
}

export const Header: React.FC<HeaderProps> = React.memo(({
  activeTab,
  metaConfig,
  accounts,
  selectedAccountId,
  dateRange,
  setDateRange,
  onRefresh,
  isLoading,
  syncProgress,
  lastUpdatedTime,
  session,
  isAdmin = true,
  userProfile,
  onNavigateIntegrations,
  onNavigateProfile
}) => {
  const displayTimestamp = lastUpdatedTime || new Date().toLocaleString('pt-BR');
  const activeTimezone =
    accounts.find(a => a.id === selectedAccountId)?.timezone_name || 'America/Sao_Paulo';
  const tokenExp = getTokenExpirationInfo(metaConfig.tokenExpiresAt, metaConfig.tokenSource);

  const resolvedProfile = userProfile || resolveUserProfile(session);
  const [avatarError, setAvatarError] = useState(false);

  useEffect(() => {
    setAvatarError(false);
  }, [resolvedProfile.avatar_url]);

  const avatarPreset = getAvatarPreset(resolvedProfile.avatar_preset_id);
  const showPhoto = Boolean(resolvedProfile.avatar_url && !avatarError);

  return (
    <header className="bg-white border-b border-zinc-200/90 px-6 py-4 space-y-3.5 sticky top-0 z-30">
      {/* Top Utility Bar */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-extrabold text-zinc-900 tracking-tight flex items-center gap-3">
            {activeTab === 'gerenciador' && 'Torre de Controle'}
            {activeTab === 'integracoes' && 'BMs & Clientes'}
            {activeTab === 'usuarios' && 'Usuários'}
            {activeTab === 'perfil' && 'Perfil'}
          </h1>
          <p className="text-xs text-zinc-500 mt-0.5">
            {activeTab === 'gerenciador'
              ? `Saúde das contas em tempo real • Última atualização: ${displayTimestamp}`
              : activeTab === 'integracoes'
              ? 'Conecte seu Facebook e gerencie as contas monitoradas na Torre de Controle'
              : activeTab === 'usuarios'
              ? 'Cadastre gestores vinculados ao Supabase e controle o acesso às carteiras'
              : 'Personalize seu nome, cargo e foto exibidos no topo do painel'}
          </p>
        </div>

        {/* Right Area: Aviso discreto de expiração do token + Perfil */}
        <div className="flex items-center gap-3">
          {isAdmin && (tokenExp.status === 'EXPIRING_SOON' || tokenExp.status === 'EXPIRED') && (
            <button
              type="button"
              onClick={onNavigateIntegrations}
              className={`hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                tokenExp.status === 'EXPIRED'
                  ? 'bg-red-50 border-red-200 text-red-700 hover:bg-red-100'
                  : 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
              }`}
              title="Clique para reconectar sua conta do Facebook em 1 clique"
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{tokenExp.label} • Reconectar</span>
            </button>
          )}

          <button
            type="button"
            onClick={onNavigateProfile}
            title="Personalizar perfil"
            className={`flex items-center gap-2.5 px-2 py-1 rounded-xl transition-colors cursor-pointer ${
              activeTab === 'perfil'
                ? 'bg-zinc-100 ring-1 ring-zinc-300/80'
                : 'hover:bg-zinc-100/80'
            }`}
          >
            {showPhoto ? (
              <img
                src={resolvedProfile.avatar_url!}
                alt={resolvedProfile.display_name}
                onError={() => setAvatarError(true)}
                className="w-8 h-8 rounded-full object-cover border border-zinc-200 shadow-sm shrink-0"
              />
            ) : (
              <div
                className={`w-8 h-8 rounded-full font-black flex items-center justify-center text-xs shadow-sm shrink-0 ${avatarPreset.bgClass} ${avatarPreset.textClass}`}
              >
                {resolvedProfile.avatar_initials}
              </div>
            )}
            <div className="hidden sm:flex flex-col text-left leading-tight">
              <span className="text-xs font-bold text-zinc-900 max-w-[170px] truncate">
                {resolvedProfile.display_name}
              </span>
              <span className="text-[10px] text-zinc-500 max-w-[170px] truncate">
                {resolvedProfile.role_title}
              </span>
            </div>
          </button>
        </div>
      </div>

      {/* Global Period & Force Refresh Bar */}
      {activeTab === 'gerenciador' && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Seletor completo com calendário personalizado (padrão Meta Ads) */}
            <DateRangePicker
              value={dateRange}
              onChange={setDateRange}
              timezone={activeTimezone}
            />

            {/* Botão de Atualização Manual Forçada (limpa cache TTL) */}
            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              className="flex items-center gap-2 bg-brand-neon text-zinc-950 font-extrabold text-xs px-3.5 py-1.5 rounded-lg hover:bg-brand-neonHover transition-all shadow-sm border border-lime-400/60 disabled:opacity-60 cursor-pointer"
              title="Limpa o cache e sincroniza todas as contas agora na Meta API"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>
                {isLoading && syncProgress && syncProgress.total > 0
                  ? `Sincronizando ${syncProgress.done}/${syncProgress.total}...`
                  : isLoading
                  ? 'Atualizando...'
                  : 'Atualizar'}
              </span>
            </button>
          </div>
        </div>
      )}
    </header>
  );
});

Header.displayName = 'Header';
