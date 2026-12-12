import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  ExternalLink,
  Sparkles,
  CreditCard,
  Wallet,
  Cpu,
  Target,
  UserPlus,
  Bell,
  Building2,
  Check,
  User
} from 'lucide-react';
import {
  ClientHealthConfig,
  MetaAccountCarteiraItem,
  PaymentModeOverride
} from '../types/meta';
import {
  DEFAULT_ALERT_DAYS_THRESHOLD,
  getClientConfigSync,
  normalizeClaudeProjectUrl,
  upsertClientConfig
} from '../services/clientConfigService';
import { KNOWN_TRAFFIC_MANAGERS } from '../services/goalsSyncService';

interface ClientConfigModalProps {
  isOpen: boolean;
  account: MetaAccountCarteiraItem | null;
  focusField?: 'claude_url' | 'meta_cpl' | 'general';
  onClose: () => void;
  onSaved: (updated: ClientHealthConfig) => void;
}

export const ClientConfigModal: React.FC<ClientConfigModalProps> = ({
  isOpen,
  account,
  focusField = 'general',
  onClose,
  onSaved
}) => {
  const [displayName, setDisplayName] = useState('');
  const [bmName, setBmName] = useState('');
  const [managerName, setManagerName] = useState('');
  const [claudeUrl, setClaudeUrl] = useState('');
  const [paymentMode, setPaymentMode] = useState<PaymentModeOverride>('auto');
  const [alertDays, setAlertDays] = useState(String(DEFAULT_ALERT_DAYS_THRESHOLD));
  const [metaCpl, setMetaCpl] = useState('');
  const [metaCps, setMetaCps] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const claudeInputRef = useRef<HTMLInputElement>(null);
  const cplInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen || !account) return;
    const saved = getClientConfigSync(account.id);
    setDisplayName(saved.display_name || account.name || '');
    setBmName(saved.bm_name || account.business_name || '');
    setManagerName(saved.manager_name || account.manager_name || '');
    setClaudeUrl(saved.claude_project_url || account.claude_project_url || '');
    setPaymentMode(saved.payment_mode || account.payment_mode || 'auto');
    setAlertDays(
      String(saved.alert_days_threshold ?? account.alert_days_threshold ?? DEFAULT_ALERT_DAYS_THRESHOLD)
    );
    setMetaCpl(
      saved.meta_cpl !== null && saved.meta_cpl !== undefined
        ? String(saved.meta_cpl).replace('.', ',')
        : account.meta_cpl
        ? String(account.meta_cpl).replace('.', ',')
        : ''
    );
    setMetaCps(
      saved.meta_cps !== null && saved.meta_cps !== undefined
        ? String(saved.meta_cps).replace('.', ',')
        : ''
    );
    setErrorMsg(null);

    const timer = setTimeout(() => {
      if (focusField === 'claude_url') {
        claudeInputRef.current?.focus();
      } else if (focusField === 'meta_cpl') {
        cplInputRef.current?.focus();
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [isOpen, account, focusField]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !account) return null;

  const parseOptionalMoney = (raw: string): number | null => {
    const cleaned = raw.replace(/R\$/gi, '').trim().replace(',', '.');
    if (!cleaned) return null;
    const num = parseFloat(cleaned);
    if (isNaN(num) || num <= 0) return null;
    return parseFloat(num.toFixed(2));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedUrl = claudeUrl.trim();
    const normalizedUrl = trimmedUrl ? normalizeClaudeProjectUrl(trimmedUrl) : null;
    if (trimmedUrl && !normalizedUrl) {
      setErrorMsg('URL do projeto no Claude inválida. Ex.: https://claude.ai/project/...');
      return;
    }

    const parsedDays = parseFloat(alertDays.replace(',', '.'));
    const safeDays = !isNaN(parsedDays) && parsedDays >= 1 ? Math.min(30, parsedDays) : DEFAULT_ALERT_DAYS_THRESHOLD;

    setIsSaving(true);
    try {
      const updated = await upsertClientConfig(account.id, {
        display_name: displayName.trim() || undefined,
        bm_id: account.business_id,
        bm_name: bmName.trim() || account.business_name,
        manager_name: managerName.trim() || null,
        payment_mode: paymentMode,
        alert_days_threshold: safeDays,
        meta_cpl: parseOptionalMoney(metaCpl),
        meta_cps: parseOptionalMoney(metaCps),
        claude_project_url: normalizedUrl
      });
      onSaved(updated);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível salvar a configuração.');
    } finally {
      setIsSaving(false);
    }
  };

  const detectedHint =
    account.detected_payment_method === 'PREPAY'
      ? 'Pré-pago (PIX/Boleto)'
      : account.detected_payment_method === 'POSTPAY'
      ? account.payment_label || 'Pós-pago (Cartão)'
      : 'Não detectado';

  const previewClaudeUrl = normalizeClaudeProjectUrl(claudeUrl);

  return (
    <div
      className="fixed inset-0 z-[120] bg-zinc-950/50 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white border border-zinc-200 rounded-2xl shadow-2xl overflow-hidden text-zinc-900"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200 flex items-center justify-between gap-3 bg-zinc-50">
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold text-zinc-950 truncate">
              Configurar Projeto
            </h2>
            <p className="text-[11px] text-zinc-500 font-mono truncate mt-0.5">
              {account.raw_id} {account.business_name ? `• ${account.business_name}` : ''}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/70 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
              {errorMsg}
            </div>
          )}

          {/* Apelido & BM */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-zinc-700 mb-1">
                Nome / Apelido do Projeto
              </label>
              <input
                type="text"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                placeholder="Ex: [FA] Dra. Sandy"
                className="w-full bg-white border border-zinc-300 focus:border-zinc-900 rounded-xl px-3 py-2 text-xs text-zinc-900 placeholder-zinc-400 outline-none transition-colors"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-zinc-700 mb-1 flex items-center gap-1">
                <Building2 className="w-3 h-3 text-zinc-400" />
                <span>Business Manager (BM)</span>
              </label>
              <input
                type="text"
                value={bmName}
                onChange={e => setBmName(e.target.value)}
                placeholder="Ex: Fazendo Acontecer"
                className="w-full bg-white border border-zinc-300 focus:border-zinc-900 rounded-xl px-3 py-2 text-xs text-zinc-900 placeholder-zinc-400 outline-none transition-colors"
              />
            </div>
          </div>

          {/* Gestor de Tráfego */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] font-bold text-zinc-700 flex items-center gap-1">
                <User className="w-3 h-3 text-zinc-400" />
                <span>Gestor de Tráfego</span>
              </label>
              <div className="flex items-center gap-1">
                {KNOWN_TRAFFIC_MANAGERS.map(mgr => (
                  <button
                    key={mgr}
                    type="button"
                    onClick={() => setManagerName(mgr)}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-colors cursor-pointer ${
                      managerName.toLowerCase() === mgr.toLowerCase()
                        ? 'bg-zinc-900 text-brand-neon border-zinc-900'
                        : 'bg-zinc-50 text-zinc-600 border-zinc-200 hover:border-zinc-400 hover:text-zinc-900'
                    }`}
                  >
                    {mgr}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="text"
              value={managerName}
              onChange={e => setManagerName(e.target.value)}
              placeholder="Ex: Vinicius, Jhonattan, Maisa ou Wilhian"
              className="w-full bg-white border border-zinc-300 focus:border-zinc-900 rounded-xl px-3 py-2 text-xs text-zinc-900 placeholder-zinc-400 outline-none transition-colors"
            />
          </div>

          {/* URL do Projeto no Claude */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] font-bold text-zinc-700 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-zinc-900" />
                <span>Link do Projeto / Chat no Claude</span>
              </label>
              {previewClaudeUrl && (
                <a
                  href={previewClaudeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-zinc-900 hover:underline flex items-center gap-1 font-bold"
                >
                  <span>Testar link</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
            <input
              ref={claudeInputRef}
              type="text"
              value={claudeUrl}
              onChange={e => setClaudeUrl(e.target.value)}
              placeholder="https://claude.ai/project/..."
              className="w-full bg-white border border-zinc-300 focus:border-zinc-900 rounded-xl px-3 py-2 text-xs text-zinc-900 placeholder-zinc-400 font-mono outline-none transition-colors"
            />
            <p className="text-[10px] text-zinc-500 mt-1">
              Abre em 1 clique direto no card da Torre de Controle quando houver alerta nesta conta.
            </p>
          </div>

          {/* Forma de Pagamento */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-bold text-zinc-700">
                Forma de Pagamento
              </label>
              <span className="text-[10px] text-zinc-500">
                Meta detectou: <strong className="text-zinc-800">{detectedHint}</strong>
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setPaymentMode('auto')}
                className={`flex flex-col items-center justify-center gap-1 py-2 px-2 rounded-xl border text-[11px] font-bold transition-all cursor-pointer ${
                  paymentMode === 'auto'
                    ? 'bg-zinc-900 border-zinc-900 text-brand-neon shadow-sm'
                    : 'bg-zinc-50 border-zinc-200 text-zinc-600 hover:text-zinc-950 hover:border-zinc-300'
                }`}
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>Automático</span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentMode('prepay')}
                className={`flex flex-col items-center justify-center gap-1 py-2 px-2 rounded-xl border text-[11px] font-bold transition-all cursor-pointer ${
                  paymentMode === 'prepay'
                    ? 'bg-amber-50 border-amber-400 text-amber-900 shadow-sm'
                    : 'bg-zinc-50 border-zinc-200 text-zinc-600 hover:text-zinc-950 hover:border-zinc-300'
                }`}
              >
                <Wallet className="w-3.5 h-3.5" />
                <span>Pré-pago</span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentMode('postpay')}
                className={`flex flex-col items-center justify-center gap-1 py-2 px-2 rounded-xl border text-[11px] font-bold transition-all cursor-pointer ${
                  paymentMode === 'postpay'
                    ? 'bg-sky-50 border-sky-400 text-sky-900 shadow-sm'
                    : 'bg-zinc-50 border-zinc-200 text-zinc-600 hover:text-zinc-950 hover:border-zinc-300'
                }`}
              >
                <CreditCard className="w-3.5 h-3.5" />
                <span>Pós-pago</span>
              </button>
            </div>
          </div>

          {/* Metas & Alerta de Saldo */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div>
              <label className="block text-[11px] font-bold text-zinc-700 mb-1 flex items-center gap-1">
                <Target className="w-3 h-3 text-zinc-500" />
                <span>Meta CPL (R$)</span>
              </label>
              <input
                ref={cplInputRef}
                type="text"
                value={metaCpl}
                onChange={e => setMetaCpl(e.target.value)}
                placeholder="Ex: 18,00"
                className="w-full bg-white border border-zinc-300 focus:border-zinc-900 rounded-xl px-3 py-2 text-xs text-zinc-900 placeholder-zinc-400 outline-none transition-colors"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-zinc-700 mb-1 flex items-center gap-1">
                <UserPlus className="w-3 h-3 text-zinc-500" />
                <span>Meta CPS (R$)</span>
              </label>
              <input
                type="text"
                value={metaCps}
                onChange={e => setMetaCps(e.target.value)}
                placeholder="Padrão: 5,00"
                className="w-full bg-white border border-zinc-300 focus:border-zinc-900 rounded-xl px-3 py-2 text-xs text-zinc-900 placeholder-zinc-400 outline-none transition-colors"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-zinc-700 mb-1 flex items-center gap-1">
                <Bell className="w-3 h-3 text-amber-600" />
                <span>Alerta Saldo (dias)</span>
              </label>
              <input
                type="number"
                min={1}
                max={30}
                step={0.5}
                value={alertDays}
                onChange={e => setAlertDays(e.target.value)}
                className="w-full bg-white border border-zinc-300 focus:border-zinc-900 rounded-xl px-3 py-2 text-xs text-zinc-900 outline-none transition-colors"
              />
            </div>
          </div>

          {/* Footer Buttons */}
          <div className="pt-3 border-t border-zinc-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-zinc-600 hover:text-zinc-950 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              Cancelar
            </button>

            <button
              type="submit"
              disabled={isSaving}
              className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-extrabold bg-zinc-900 hover:bg-zinc-800 text-brand-neon transition-all shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {isSaving ? (
                <span>Salvando...</span>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                  <span>Salvar Projeto</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
