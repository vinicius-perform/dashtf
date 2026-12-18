import React from 'react';
import { Logo } from './Logo';
import {
  Activity,
  Building2,
  Users,
  UserCircle,
  LogOut
} from 'lucide-react';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  isAdmin?: boolean;
  onLogout?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onPrefetchIntegrations?: () => void;
  onPrefetchUsers?: () => void;
  onPrefetchProfile?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  activeTab,
  setActiveTab,
  isAdmin = true,
  onLogout,
  isCollapsed = false,
  onToggleCollapse,
  onPrefetchIntegrations,
  onPrefetchUsers,
  onPrefetchProfile
}) => {
  return (
    <aside
      className={`bg-brand-sidebar border-r border-brand-border flex flex-col shrink-0 sticky top-0 h-screen select-none transition-all duration-300 ease-in-out ${
        isCollapsed ? 'w-20' : 'w-60'
      }`}
    >
      {/* Top Brand Logo Header */}
      <div
        className={`p-4 border-b border-brand-border flex items-center ${
          isCollapsed ? 'justify-center flex-col gap-3' : 'justify-between'
        }`}
      >
        <Logo collapsed={isCollapsed} />
        <button
          type="button"
          onClick={onToggleCollapse}
          className="text-brand-textMuted hover:text-white p-1.5 rounded-lg hover:bg-zinc-800 transition-colors cursor-pointer"
          title={isCollapsed ? 'Expandir menu' : 'Recolher menu'}
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
          </svg>
        </button>
      </div>

      {/* Menu Navigation */}
      <div className="flex-1 overflow-y-auto px-3 py-4">
        {!isCollapsed && (
          <div className="px-3 mb-2 text-[10px] font-bold text-brand-textMuted uppercase tracking-wider">
            Navegação
          </div>
        )}

        <nav className="space-y-1">
          {/* Torre de Controle */}
          <button
            type="button"
            onClick={() => setActiveTab('gerenciador')}
            title={isCollapsed ? 'Torre de Controle' : undefined}
            className={`w-full flex items-center ${
              isCollapsed ? 'justify-center p-3' : 'gap-3 px-3 py-2.5'
            } rounded-lg text-sm font-semibold transition-all cursor-pointer ${
              activeTab === 'gerenciador'
                ? 'bg-brand-neon text-black font-bold shadow-md shadow-brand-neon/20'
                : 'text-zinc-300 hover:bg-zinc-800/60 hover:text-white'
            }`}
          >
            <Activity className="w-4 h-4 shrink-0" />
            {!isCollapsed && <span>Torre de Controle</span>}
          </button>

          {/* BMs & Clientes (somente Supervisor / Admin) */}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('integracoes')}
              onMouseEnter={onPrefetchIntegrations}
              onFocus={onPrefetchIntegrations}
              title={isCollapsed ? 'BMs & Clientes' : undefined}
              className={`w-full flex items-center ${
                isCollapsed ? 'justify-center p-3' : 'gap-3 px-3 py-2.5'
              } rounded-lg text-sm font-semibold transition-all cursor-pointer ${
                activeTab === 'integracoes'
                  ? 'bg-brand-neon text-black font-bold shadow-md shadow-brand-neon/20'
                  : 'text-zinc-300 hover:bg-zinc-800/60 hover:text-white'
              }`}
            >
              <Building2 className="w-4 h-4 shrink-0" />
              {!isCollapsed && <span>BMs & Clientes</span>}
            </button>
          )}

          {/* Usuários (somente Supervisor / Admin) */}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('usuarios')}
              onMouseEnter={onPrefetchUsers}
              onFocus={onPrefetchUsers}
              title={isCollapsed ? 'Usuários' : undefined}
              className={`w-full flex items-center ${
                isCollapsed ? 'justify-center p-3' : 'gap-3 px-3 py-2.5'
              } rounded-lg text-sm font-semibold transition-all cursor-pointer ${
                activeTab === 'usuarios'
                  ? 'bg-brand-neon text-black font-bold shadow-md shadow-brand-neon/20'
                  : 'text-zinc-300 hover:bg-zinc-800/60 hover:text-white'
              }`}
            >
              <Users className="w-4 h-4 shrink-0" />
              {!isCollapsed && <span>Usuários</span>}
            </button>
          )}

          {/* Perfil */}
          <button
            type="button"
            onClick={() => setActiveTab('perfil')}
            onMouseEnter={onPrefetchProfile}
            onFocus={onPrefetchProfile}
            title={isCollapsed ? 'Perfil' : undefined}
            className={`w-full flex items-center ${
              isCollapsed ? 'justify-center p-3' : 'gap-3 px-3 py-2.5'
            } rounded-lg text-sm font-semibold transition-all cursor-pointer ${
              activeTab === 'perfil'
                ? 'bg-brand-neon text-black font-bold shadow-md shadow-brand-neon/20'
                : 'text-zinc-300 hover:bg-zinc-800/60 hover:text-white'
            }`}
          >
            <UserCircle className="w-4 h-4 shrink-0" />
            {!isCollapsed && <span>Perfil</span>}
          </button>
        </nav>
      </div>

      {/* Footer Logout */}
      {onLogout && (
        <div className="p-3 border-t border-brand-border">
          <button
            type="button"
            onClick={onLogout}
            title={isCollapsed ? 'Sair da Conta' : undefined}
            className={`w-full flex items-center ${
              isCollapsed ? 'justify-center p-3' : 'gap-3 px-3 py-2'
            } rounded-lg text-sm font-semibold text-red-400 hover:text-red-300 hover:bg-red-500/10 transition-colors cursor-pointer`}
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!isCollapsed && <span>Sair</span>}
          </button>
        </div>
      )}
    </aside>
  );
});

Sidebar.displayName = 'Sidebar';
