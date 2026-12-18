import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  Wand2,
  X
} from 'lucide-react';
import {
  createManagedUser,
  deleteManagedUser,
  generateSecurePassword,
  listManagedUsers,
  ManagedUser,
  ManagerPortfolioSummary,
  matchesManagerName,
  updateManagedUser,
  UserRole
} from '../services/userManagementService';
import { deriveInitials, getAvatarPreset } from '../services/userProfileService';

interface UsersViewProps {
  currentUserId?: string;
  onRelogin?: () => void;
}

interface CreatedCredentialsBanner {
  name: string;
  email: string;
  password: string;
  role: UserRole;
  manager_name: string | null;
  isPasswordReset?: boolean;
}

const DEFAULT_MANAGERS = ['Jhonattan', 'Wilhian', 'Maisa'];

function formatLastAccess(iso: string | null): string {
  if (!iso) return 'Nunca acessou';
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return '—';
  }
}

export const UsersView: React.FC<UsersViewProps> = ({ currentUserId, onRelogin }) => {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [portfolios, setPortfolios] = useState<ManagerPortfolioSummary[]>([]);
  const [totalActiveAccounts, setTotalActiveAccounts] = useState<number>(0);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [searchTerm, setSearchTerm] = useState<string>('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'manager' | 'admin' | 'inactive'>('all');

  // Modal de criação / edição
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingUser, setEditingUser] = useState<ManagedUser | null>(null);
  const [formName, setFormName] = useState<string>('');
  const [formEmail, setFormEmail] = useState<string>('');
  const [formPassword, setFormPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [formRole, setFormRole] = useState<UserRole>('manager');
  const [formManagerName, setFormManagerName] = useState<string>('');
  const [formCustomManager, setFormCustomManager] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // Confirmação de exclusão e ações em linha
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<ManagedUser | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [createdBanner, setCreatedBanner] = useState<CreatedCredentialsBanner | null>(null);
  const [copiedBanner, setCopiedBanner] = useState<boolean>(false);

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast(prev => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadData = useCallback(async (silent = false) => {
    if (silent) setIsRefreshing(true);
    else setIsLoading(true);
    setLoadError(null);

    try {
      const res = await listManagedUsers();
      setUsers(res.users);
      setPortfolios(res.manager_portfolios);
      setTotalActiveAccounts(res.total_active_accounts);
    } catch (err: any) {
      setLoadError(err?.message || 'Erro ao carregar usuários do Supabase.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  // Fechar modais com ESC
  useEffect(() => {
    if (!modalMode && !confirmDeleteUser) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        setModalMode(null);
        setConfirmDeleteUser(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalMode, confirmDeleteUser, isSubmitting]);

  // Lista consolidada de gestores disponíveis para vínculo (carteira real + gestores conhecidos)
  const availableManagers = useMemo(() => {
    const map = new Map<string, number>();
    portfolios.forEach(p => map.set(p.name, p.count));
    DEFAULT_MANAGERS.forEach(name => {
      const exists = Array.from(map.keys()).some(k => matchesManagerName(k, name));
      if (!exists) map.set(name, 0);
    });
    return Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [portfolios]);

  // Cobertura dos gestores operacionais (exclui Vinicius se ele já é supervisor, ou mostra todos da equipe)
  const teamManagersCoverage = useMemo(() => {
    return availableManagers
      .filter(m => !matchesManagerName(m.name, 'Vinicius'))
      .map(m => {
        const linkedUsers = users.filter(
          u => u.role === 'manager' && matchesManagerName(u.manager_name, m.name)
        );
        const activeUser = linkedUsers.find(u => u.is_active) || linkedUsers[0] || null;
        return {
          ...m,
          linkedUser: activeUser
        };
      });
  }, [availableManagers, users]);

  const getAccountCountForManager = useCallback(
    (managerName: string | null): number => {
      if (!managerName) return 0;
      const found = portfolios.find(p => matchesManagerName(p.name, managerName));
      return found ? found.count : 0;
    },
    [portfolios]
  );

  const openCreateModal = useCallback(
    (presetManager?: string) => {
      setEditingUser(null);
      setModalMode('create');
      setFormName(presetManager || '');
      setFormEmail('');
      setFormPassword(generateSecurePassword(10));
      setShowPassword(true);
      setFormRole('manager');
      setFormManagerName(
        presetManager || teamManagersCoverage.find(m => !m.linkedUser)?.name || availableManagers[0]?.name || ''
      );
      setFormCustomManager(false);
      setFormError(null);
    },
    [teamManagersCoverage, availableManagers]
  );

  const openEditModal = useCallback(
    (user: ManagedUser) => {
      setEditingUser(user);
      setModalMode('edit');
      setFormName(user.name);
      setFormEmail(user.email);
      setFormPassword('');
      setShowPassword(false);
      setFormRole(user.role);
      const existingMgr = user.manager_name || '';
      const matchesKnown = availableManagers.some(m => matchesManagerName(m.name, existingMgr));
      setFormManagerName(
        matchesKnown
          ? availableManagers.find(m => matchesManagerName(m.name, existingMgr))?.name || existingMgr
          : existingMgr
      );
      setFormCustomManager(Boolean(existingMgr && !matchesKnown));
      setFormError(null);
    },
    [availableManagers]
  );

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const cleanName = formName.trim();
    const cleanEmail = formEmail.trim().toLowerCase();
    const cleanManager = formManagerName.trim() || null;

    if (cleanName.length < 2) {
      setFormError('Informe o nome completo ou de exibição do usuário.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFormError('Informe um e-mail válido.');
      return;
    }
    if (formRole === 'manager' && !cleanManager) {
      setFormError('Selecione a carteira de gestor vinculada (ex.: Jhonattan, Wilhian ou Maisa).');
      return;
    }
    if (modalMode === 'create' && formPassword.length < 6) {
      setFormError('A senha inicial deve ter pelo menos 6 caracteres.');
      return;
    }
    if (modalMode === 'edit' && formPassword.length > 0 && formPassword.length < 6) {
      setFormError('A nova senha deve ter pelo menos 6 caracteres.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (modalMode === 'create') {
        const created = await createManagedUser({
          name: cleanName,
          email: cleanEmail,
          password: formPassword,
          role: formRole,
          manager_name: formRole === 'manager' ? cleanManager : null
        });
        setUsers(prev => [...prev, created]);
        setCreatedBanner({
          name: created.name,
          email: created.email,
          password: formPassword,
          role: created.role,
          manager_name: created.manager_name
        });
        setCopiedBanner(false);
        setModalMode(null);
        showToast('success', `${created.name} cadastrado com sucesso no Supabase Auth!`);
      } else if (modalMode === 'edit' && editingUser) {
        const updated = await updateManagedUser({
          user_id: editingUser.id,
          name: cleanName,
          email: cleanEmail,
          password: formPassword || undefined,
          role: formRole,
          manager_name: formRole === 'manager' ? cleanManager : null
        });
        setUsers(prev => prev.map(u => (u.id === updated.id ? updated : u)));
        if (formPassword) {
          setCreatedBanner({
            name: updated.name,
            email: updated.email,
            password: formPassword,
            role: updated.role,
            manager_name: updated.manager_name,
            isPasswordReset: true
          });
          setCopiedBanner(false);
        }
        setModalMode(null);
        showToast('success', `Dados de ${updated.name} atualizados no Supabase.`);
      }
    } catch (err: any) {
      setFormError(err?.message || 'Erro ao salvar usuário no Supabase.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleActive = async (user: ManagedUser) => {
    setBusyUserId(user.id);
    try {
      const updated = await updateManagedUser({
        user_id: user.id,
        is_active: !user.is_active
      });
      setUsers(prev => prev.map(u => (u.id === updated.id ? updated : u)));
      showToast(
        'success',
        updated.is_active
          ? `Acesso de ${updated.name} reativado no Supabase.`
          : `Acesso de ${updated.name} desativado no Supabase.`
      );
    } catch (err: any) {
      showToast('error', err?.message || 'Não foi possível alterar o status do usuário.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteUser) return;
    setBusyUserId(confirmDeleteUser.id);
    try {
      await deleteManagedUser(confirmDeleteUser.id);
      setUsers(prev => prev.filter(u => u.id !== confirmDeleteUser.id));
      showToast('success', `${confirmDeleteUser.name} removido do Supabase Auth.`);
      setConfirmDeleteUser(null);
    } catch (err: any) {
      showToast('error', err?.message || 'Erro ao excluir usuário do Supabase.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleCopyCredentials = (banner: CreatedCredentialsBanner) => {
    const appUrl = window.location.origin;
    const scopeLine =
      banner.role === 'manager' && banner.manager_name
        ? `📊 Carteira vinculada: *${banner.manager_name}* (Torre de Controle + Perfil)`
        : `🛡️ Perfil: *Supervisor / Acesso completo*`;

    const text =
      `Olá, ${banner.name}! Seu acesso à Torre de Controle já está pronto 🚀\n\n` +
      `🔗 Link: ${appUrl}\n` +
      `📧 E-mail: ${banner.email}\n` +
      `🔑 Senha: ${banner.password}\n` +
      `${scopeLine}\n\n` +
      `Você pode personalizar sua foto e nome na aba *Perfil* assim que entrar.`;

    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedBanner(true);
    window.setTimeout(() => setCopiedBanner(false), 2500);
  };

  const filteredUsers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return users.filter(u => {
      if (roleFilter === 'manager' && (u.role !== 'manager' || !u.is_active)) return false;
      if (roleFilter === 'admin' && (u.role !== 'admin' || !u.is_active)) return false;
      if (roleFilter === 'inactive' && u.is_active) return false;

      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.manager_name || '').toLowerCase().includes(q)
      );
    });
  }, [users, roleFilter, searchTerm]);

  const counts = useMemo(() => {
    let managers = 0;
    let admins = 0;
    let inactive = 0;
    users.forEach(u => {
      if (!u.is_active) inactive++;
      else if (u.role === 'admin') admins++;
      else managers++;
    });
    return { total: users.length, managers, admins, inactive };
  }, [users]);

  return (
    <div className="p-5 sm:p-6 max-w-6xl mx-auto space-y-6 bg-white">
      {/* TOAST DE FEEDBACK */}
      {toast && (
        <div
          className={`rounded-xl px-4 py-3 border text-xs font-semibold flex items-center justify-between gap-3 ${
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-current opacity-60 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* BANNER PÓS-CADASTRO / REDEFINIÇÃO DE SENHA COM CÓPIA 1-CLIQUE */}
      {createdBanner && (
        <div className="rounded-2xl border border-emerald-300 bg-emerald-50/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-extrabold text-emerald-900">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>
                {createdBanner.isPasswordReset
                  ? `Nova senha salva no Supabase para ${createdBanner.name}`
                  : `${createdBanner.name} cadastrado no Supabase Auth e pronto para entrar!`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-emerald-900/90">
              <span>
                E-mail: <strong className="font-mono">{createdBanner.email}</strong>
              </span>
              <span>
                Senha: <strong className="font-mono bg-white px-1.5 py-0.5 rounded border border-emerald-200">{createdBanner.password}</strong>
              </span>
              {createdBanner.role === 'manager' && createdBanner.manager_name && (
                <span>
                  Carteira: <strong>{createdBanner.manager_name}</strong>
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleCopyCredentials(createdBanner)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold bg-zinc-900 hover:bg-zinc-800 text-brand-neon transition-colors cursor-pointer"
            >
              {copiedBanner ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedBanner ? 'Copiado!' : 'Copiar acesso p/ WhatsApp'}</span>
            </button>
            <button
              type="button"
              onClick={() => setCreatedBanner(null)}
              className="p-2 rounded-lg text-emerald-800/70 hover:text-emerald-950 hover:bg-emerald-100 cursor-pointer"
              title="Fechar aviso"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ERRO DE CONEXÃO COM A EDGE FUNCTION */}
      {loadError && (
        <div className="rounded-2xl border border-red-200 bg-red-50/90 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-bold text-red-900">Não foi possível consultar o Supabase Auth</p>
              <p className="text-xs text-red-700">{loadError}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onRelogin &&
              /expirad|inv[aá]lid|sess[aã]o|login novamente/i.test(loadError) && (
                <button
                  type="button"
                  onClick={onRelogin}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold bg-zinc-900 text-brand-neon hover:bg-zinc-800 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Entrar novamente</span>
                </button>
              )}
            <button
              type="button"
              onClick={() => loadData(false)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white border border-red-200 text-red-700 hover:bg-red-100 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Tentar novamente</span>
            </button>
          </div>
        </div>
      )}

      {/* 1. COBERTURA RÁPIDA DOS GESTORES DA CARTEIRA (JHONATTAN, WILHIAN, MAISA) */}
      <section className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-extrabold text-zinc-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-zinc-700" />
              <span>Gestores da Carteira</span>
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              Cada gestor cadastrado acessa automaticamente apenas as próprias contas e vê somente as abas{' '}
              <strong className="text-zinc-700">Torre de Controle</strong> e{' '}
              <strong className="text-zinc-700">Perfil</strong>.
            </p>
          </div>

          <button
            type="button"
            onClick={() => openCreateModal()}
            disabled={isLoading || Boolean(loadError)}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-extrabold bg-zinc-900 hover:bg-zinc-800 text-brand-neon shadow-sm transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            <UserPlus className="w-4 h-4" />
            <span>Cadastrar gestor</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {teamManagersCoverage.map(mgr => {
            const linked = mgr.linkedUser;
            const isLinkedActive = Boolean(linked?.is_active);
            return (
              <div
                key={mgr.name}
                className={`rounded-xl border p-4 bg-white transition-all flex flex-col justify-between gap-3 ${
                  isLinkedActive
                    ? 'border-emerald-200/90'
                    : linked && !linked.is_active
                    ? 'border-zinc-200 opacity-80'
                    : 'border-amber-200/90'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-extrabold text-zinc-900 truncate">{mgr.name}</span>
                      <span className="px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-700 text-[11px] font-bold">
                        {mgr.count} {mgr.count === 1 ? 'conta' : 'contas'}
                      </span>
                    </div>
                    {linked ? (
                      <p className="text-[11px] text-zinc-500 mt-1 truncate font-mono">{linked.email}</p>
                    ) : (
                      <p className="text-[11px] text-amber-700 mt-1 font-medium">
                        Ainda sem login cadastrado no Supabase
                      </p>
                    )}
                  </div>

                  {isLinkedActive ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                      <UserCheck className="w-3 h-3" />
                      Ativo
                    </span>
                  ) : linked ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100 text-zinc-600 border border-zinc-200 shrink-0">
                      <UserX className="w-3 h-3" />
                      Desativado
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200 shrink-0">
                      Pendente
                    </span>
                  )}
                </div>

                {linked ? (
                  <button
                    type="button"
                    onClick={() => openEditModal(linked)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-100 hover:bg-zinc-200 text-zinc-800 transition-colors cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Gerenciar acesso</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openCreateModal(mgr.name)}
                    disabled={isLoading || Boolean(loadError)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold bg-brand-neon hover:bg-brand-neonHover text-zinc-950 border border-lime-400/60 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Criar login para {mgr.name}</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 2. BARRA DE FILTROS + LISTA COMPLETA DE USUÁRIOS NO SUPABASE */}
      <section className="rounded-2xl border border-zinc-200/90 bg-white shadow-sm overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-zinc-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'Todos', count: counts.total },
                { id: 'manager', label: 'Gestores', count: counts.managers },
                { id: 'admin', label: 'Supervisores', count: counts.admins },
                ...(counts.inactive > 0
                  ? [{ id: 'inactive' as const, label: 'Desativados', count: counts.inactive }]
                  : [])
              ] as Array<{ id: 'all' | 'manager' | 'admin' | 'inactive'; label: string; count: number }>
            ).map(tab => {
              const active = roleFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRoleFilter(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    active
                      ? 'bg-zinc-900 text-brand-neon'
                      : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`px-1.5 rounded text-[10px] font-bold ${
                      active ? 'bg-white/15 text-brand-neon' : 'bg-white text-zinc-600'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Buscar nome, e-mail ou carteira..."
                className="w-full pl-8 pr-3 py-2 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-xs text-zinc-900 placeholder-zinc-400 outline-none transition-colors"
              />
            </div>

            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={isRefreshing || isLoading}
              title="Recarregar usuários do Supabase"
              className="p-2 rounded-xl border border-zinc-200 hover:border-zinc-300 bg-white text-zinc-600 hover:text-zinc-900 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* CORPO DA LISTA */}
        {isLoading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-zinc-500">
            <Loader2 className="w-6 h-6 text-zinc-900 animate-spin" />
            <span className="text-xs font-semibold">Carregando usuários do Supabase Auth...</span>
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="py-14 px-6 text-center space-y-2">
            <Users className="w-8 h-8 text-zinc-300 mx-auto" />
            <p className="text-sm font-bold text-zinc-700">Nenhum usuário encontrado</p>
            <p className="text-xs text-zinc-500">
              {searchTerm
                ? 'Ajuste sua busca ou limpe os filtros.'
                : 'Clique em "Cadastrar gestor" para criar o primeiro acesso no Supabase.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-100">
            {filteredUsers.map(user => {
              const isSelf = Boolean(currentUserId && user.id === currentUserId);
              const isProtected = isSelf || user.is_primary_admin;
              const isBusy = busyUserId === user.id;
              const preset = getAvatarPreset(user.avatar_preset_id);
              const initials = user.avatar_initials || deriveInitials(user.name || user.email);
              const mgrCount =
                user.role === 'admin'
                  ? totalActiveAccounts
                  : getAccountCountForManager(user.manager_name);

              return (
                <div
                  key={user.id}
                  className={`p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors ${
                    user.is_active ? 'hover:bg-zinc-50/70' : 'bg-zinc-50/70 opacity-75'
                  }`}
                >
                  {/* Identidade */}
                  <div className="flex items-center gap-3.5 min-w-0">
                    {user.avatar_url ? (
                      <img
                        src={user.avatar_url}
                        alt={user.name}
                        className="w-10 h-10 rounded-full object-cover border border-zinc-200 shrink-0"
                      />
                    ) : (
                      <div
                        className={`w-10 h-10 rounded-full font-black flex items-center justify-center text-xs shrink-0 ${preset.bgClass} ${preset.textClass}`}
                      >
                        {initials}
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-extrabold text-zinc-900 truncate">
                          {user.name}
                        </span>
                        {isSelf && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-zinc-900 text-brand-neon">
                            Você
                          </span>
                        )}
                        {user.role === 'admin' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-zinc-900 text-white">
                            <ShieldCheck className="w-3 h-3 text-brand-neon" />
                            Supervisor
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-200">
                            <Shield className="w-3 h-3" />
                            Gestor de Tráfego
                          </span>
                        )}
                        {!user.is_active && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-50 text-red-700 border border-red-200">
                            Desativado
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                        <span className="font-mono text-zinc-600">{user.email}</span>
                        <span>•</span>
                        {user.role === 'admin' ? (
                          <span>Todas as contas ({mgrCount}) • Acesso completo</span>
                        ) : (
                          <span>
                            Carteira:{' '}
                            <strong className="text-zinc-800">
                              {user.manager_name || 'Sem vínculo'}
                            </strong>{' '}
                            ({mgrCount} {mgrCount === 1 ? 'conta' : 'contas'}) • Torre de Controle + Perfil
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Último acesso + Ações */}
                  <div className="flex flex-wrap items-center justify-between lg:justify-end gap-3 shrink-0">
                    <div className="text-left lg:text-right">
                      <div className="text-[10px] uppercase font-bold text-zinc-400">Último acesso</div>
                      <div className="text-xs font-semibold text-zinc-700">
                        {formatLastAccess(user.last_sign_in_at)}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(user)}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-100 text-zinc-700 border border-zinc-200 transition-colors cursor-pointer disabled:opacity-50"
                        title="Editar dados ou redefinir senha"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Editar</span>
                      </button>

                      {!isProtected && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleToggleActive(user)}
                            disabled={isBusy}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                              user.is_active
                                ? 'bg-white hover:bg-amber-50 text-amber-700 border-zinc-200 hover:border-amber-200'
                                : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
                            }`}
                            title={user.is_active ? 'Desativar acesso' : 'Reativar acesso'}
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : user.is_active ? (
                              <UserX className="w-3.5 h-3.5" />
                            ) : (
                              <UserCheck className="w-3.5 h-3.5" />
                            )}
                            <span>{user.is_active ? 'Desativar' : 'Reativar'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setConfirmDeleteUser(user)}
                            disabled={isBusy}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-red-600 hover:bg-red-50 border border-transparent hover:border-red-200 transition-colors cursor-pointer disabled:opacity-50"
                            title="Excluir usuário do Supabase"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* MODAL CRIAR / EDITAR USUÁRIO */}
      {modalMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/55 backdrop-blur-[1px] p-4"
          onClick={() => !isSubmitting && setModalMode(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-zinc-100 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-zinc-900 text-brand-neon flex items-center justify-center">
                  {modalMode === 'create' ? <UserPlus className="w-4 h-4" /> : <Edit3 className="w-4 h-4" />}
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-zinc-900">
                    {modalMode === 'create' ? 'Cadastrar usuário no Supabase' : `Editar ${editingUser?.name}`}
                  </h3>
                  <p className="text-[11px] text-zinc-500">
                    {modalMode === 'create'
                      ? 'A conta é criada e confirmada automaticamente no Supabase Auth.'
                      : 'Atualize dados, carteira vinculada ou defina uma nova senha.'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => !isSubmitting && setModalMode(null)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="p-6 space-y-4">
              {formError && (
                <div className="rounded-xl px-3.5 py-2.5 bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Perfil de Acesso */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-zinc-700 block">Tipo de acesso</label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={Boolean(editingUser?.is_primary_admin || editingUser?.id === currentUserId)}
                    onClick={() => setFormRole('manager')}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-50 ${
                      formRole === 'manager'
                        ? 'bg-zinc-900 text-white border-zinc-900 shadow-sm'
                        : 'bg-zinc-50 hover:bg-zinc-100 text-zinc-700 border-zinc-200'
                    }`}
                  >
                    <div className="text-xs font-extrabold flex items-center gap-1.5">
                      <Shield className={`w-3.5 h-3.5 ${formRole === 'manager' ? 'text-brand-neon' : 'text-zinc-500'}`} />
                      <span>Gestor de Tráfego</span>
                    </div>
                    <p className={`text-[10px] mt-1 leading-snug ${formRole === 'manager' ? 'text-zinc-300' : 'text-zinc-500'}`}>
                      Vê somente suas contas + Torre de Controle e Perfil.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setFormRole('admin')}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      formRole === 'admin'
                        ? 'bg-zinc-900 text-white border-zinc-900 shadow-sm'
                        : 'bg-zinc-50 hover:bg-zinc-100 text-zinc-700 border-zinc-200'
                    }`}
                  >
                    <div className="text-xs font-extrabold flex items-center gap-1.5">
                      <ShieldCheck className={`w-3.5 h-3.5 ${formRole === 'admin' ? 'text-brand-neon' : 'text-zinc-500'}`} />
                      <span>Supervisor / Admin</span>
                    </div>
                    <p className={`text-[10px] mt-1 leading-snug ${formRole === 'admin' ? 'text-zinc-300' : 'text-zinc-500'}`}>
                      Acesso completo a todas as contas, BMs e Usuários.
                    </p>
                  </button>
                </div>
              </div>

              {/* Carteira vinculada (quando Gestor) */}
              {formRole === 'manager' && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-zinc-700">
                      Carteira de contas vinculada
                    </label>
                    <button
                      type="button"
                      onClick={() => setFormCustomManager(prev => !prev)}
                      className="text-[11px] font-semibold text-zinc-500 hover:text-zinc-900 underline cursor-pointer"
                    >
                      {formCustomManager ? 'Escolher da lista' : 'Digitar outro nome'}
                    </button>
                  </div>

                  {!formCustomManager ? (
                    <div className="flex flex-wrap gap-1.5">
                      {availableManagers.map(mgr => {
                        const selected = matchesManagerName(formManagerName, mgr.name);
                        return (
                          <button
                            key={mgr.name}
                            type="button"
                            onClick={() => {
                              setFormManagerName(mgr.name);
                              if (!formName.trim() || availableManagers.some(a => matchesManagerName(a.name, formName))) {
                                setFormName(mgr.name);
                              }
                            }}
                            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                              selected
                                ? 'bg-zinc-900 text-brand-neon border-zinc-900 shadow-sm'
                                : 'bg-white hover:bg-zinc-50 text-zinc-700 border-zinc-200'
                            }`}
                          >
                            <span>{mgr.name}</span>
                            <span
                              className={`px-1.5 py-0.2 rounded text-[10px] font-bold ${
                                selected ? 'bg-white/15 text-brand-neon' : 'bg-zinc-100 text-zinc-500'
                              }`}
                            >
                              {mgr.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <input
                      type="text"
                      value={formManagerName}
                      onChange={e => setFormManagerName(e.target.value)}
                      placeholder="Nome exato do gestor no Goals / account_settings"
                      className="w-full px-3 py-2.5 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-xs font-semibold text-zinc-900 outline-none"
                    />
                  )}
                </div>
              )}

              {/* Nome */}
              <div className="space-y-1.5">
                <label htmlFor="usr-name" className="text-xs font-bold text-zinc-700 block">
                  Nome de exibição
                </label>
                <input
                  id="usr-name"
                  type="text"
                  required
                  value={formName}
                  onChange={e => setFormName(e.target.value)}
                  placeholder="Ex.: Jhonattan"
                  className="w-full px-3 py-2.5 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-xs font-semibold text-zinc-900 outline-none"
                />
              </div>

              {/* E-mail */}
              <div className="space-y-1.5">
                <label htmlFor="usr-email" className="text-xs font-bold text-zinc-700 block">
                  E-mail de login
                </label>
                <div className="relative">
                  <Mail className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="usr-email"
                    type="email"
                    required
                    value={formEmail}
                    onChange={e => setFormEmail(e.target.value)}
                    placeholder="gestor@empresa.com"
                    className="w-full pl-9 pr-3 py-2.5 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-xs font-semibold text-zinc-900 outline-none"
                  />
                </div>
              </div>

              {/* Senha */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="usr-password" className="text-xs font-bold text-zinc-700">
                    {modalMode === 'create' ? 'Senha inicial' : 'Nova senha (opcional)'}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setFormPassword(generateSecurePassword(10));
                      setShowPassword(true);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-zinc-600 hover:text-zinc-950 cursor-pointer"
                  >
                    <Wand2 className="w-3 h-3" />
                    <span>Gerar senha forte</span>
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="usr-password"
                    type={showPassword ? 'text' : 'password'}
                    required={modalMode === 'create'}
                    value={formPassword}
                    onChange={e => setFormPassword(e.target.value)}
                    placeholder={
                      modalMode === 'create'
                        ? 'Mínimo de 6 caracteres'
                        : 'Deixe vazio para manter a senha atual'
                    }
                    className="w-full pl-9 pr-10 py-2.5 bg-zinc-50 border border-zinc-200 focus:border-zinc-900 focus:bg-white rounded-xl text-xs font-mono font-semibold text-zinc-900 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(p => !p)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Botões do Modal */}
              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  disabled={isSubmitting}
                  className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-zinc-100 hover:bg-zinc-200 text-zinc-700 transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-extrabold bg-zinc-900 hover:bg-zinc-800 text-brand-neon shadow-sm transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : modalMode === 'create' ? (
                    <KeyRound className="w-3.5 h-3.5" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isSubmitting
                      ? 'Salvando no Supabase...'
                      : modalMode === 'create'
                      ? 'Cadastrar no Supabase'
                      : 'Salvar alterações'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL CONFIRMAR EXCLUSÃO */}
      {confirmDeleteUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/55 backdrop-blur-[1px] p-4"
          onClick={() => !busyUserId && setConfirmDeleteUser(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-zinc-200 shadow-2xl p-6 space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-zinc-900">
                  Excluir usuário do Supabase?
                </h3>
                <p className="text-xs text-zinc-600 mt-1 leading-relaxed">
                  <strong>{confirmDeleteUser.name}</strong> ({confirmDeleteUser.email}) perderá
                  imediatamente o acesso ao painel e será removido do Supabase Auth. As contas de
                  anúncios dele continuam intactas.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmDeleteUser(null)}
                disabled={Boolean(busyUserId)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-zinc-100 hover:bg-zinc-200 text-zinc-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={Boolean(busyUserId)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold bg-red-600 hover:bg-red-700 text-white cursor-pointer disabled:opacity-50"
              >
                {busyUserId ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>Sim, excluir</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
