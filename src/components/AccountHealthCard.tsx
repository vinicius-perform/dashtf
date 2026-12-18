import React from 'react';
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  CreditCard,
  ExternalLink,
  Instagram,
  MessageSquare,
  RefreshCw,
  Settings2,
  Target,
  User,
  UserPlus,
  Wallet
} from 'lucide-react';
import { MetaAccountCarteiraItem } from '../types/meta';
import { getAccountStatusInfo } from '../services/metaCore';
import {
  DEFAULT_ALERT_DAYS_THRESHOLD,
  DEFAULT_META_CPS
} from '../services/clientConfigService';
import { formatCurrency, formatNumber } from '../utils/formatters';

export interface AccountHealthCardProps {
  item: MetaAccountCarteiraItem;
  zeroToday: boolean;
  isCopiedCharge: boolean;
  isRefreshing?: boolean;
  isInvestmentHealthOpen?: boolean;
  onRefreshAccount?: (item: MetaAccountCarteiraItem) => void;
  onOpenInvestmentHealth?: (item: MetaAccountCarteiraItem) => void;
  onCopyRecharge: (item: MetaAccountCarteiraItem) => void;
  onOpenConfig: (
    item: MetaAccountCarteiraItem,
    focus: 'claude_url' | 'meta_cpl' | 'general'
  ) => void;
}

export const AccountHealthCard: React.FC<AccountHealthCardProps> = React.memo(({
  item,
  zeroToday,
  isCopiedCharge,
  isRefreshing = false,
  isInvestmentHealthOpen = false,
  onRefreshAccount,
  onOpenInvestmentHealth,
  onCopyRecharge,
  onOpenConfig
}) => {
  const healthLevel = item.health_level || 'SAUDAVEL';
  const reasons = item.health_reasons || [];
  const statusInfo = getAccountStatusInfo(item.account_status, item.disable_reason);
  const threshold = item.alert_days_threshold ?? DEFAULT_ALERT_DAYS_THRESHOLD;
  const prepayCritical =
    item.is_prepay_account &&
    item.remaining_days !== null &&
    item.remaining_days <= 1.5;
  const prepayWarn =
    item.is_prepay_account &&
    item.remaining_days !== null &&
    item.remaining_days > 1.5 &&
    item.remaining_days <= threshold;
  const cplAboveMeta =
    item.meta_cpl !== null &&
    item.meta_cpl > 0 &&
    item.cpl !== null &&
    item.cpl > item.meta_cpl;
  const effectiveMetaCps = item.meta_cps ?? DEFAULT_META_CPS;
  const cpsAboveMeta =
    effectiveMetaCps > 0 &&
    item.cps != null &&
    item.cps > effectiveMetaCps;
  const isGoalsLeads = item.leads_source === 'goals';
  const goalsLeadsDailyStr =
    isGoalsLeads && item.goals_leads_daily && item.goals_leads_daily.length > 0
      ? item.goals_leads_daily
          .map(d => `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}: ${d.leads}`)
          .join(' · ')
      : '';

  const topBarColor =
    healthLevel === 'CRITICO'
      ? 'bg-red-500'
      : healthLevel === 'ATENCAO'
      ? 'bg-amber-400'
      : 'bg-emerald-500';

  const cardBorderColor =
    healthLevel === 'CRITICO'
      ? 'border-red-200/90 hover:border-red-300'
      : healthLevel === 'ATENCAO'
      ? 'border-amber-200/90 hover:border-amber-300'
      : 'border-zinc-200 hover:border-zinc-300';

  return (
    <div
      className={`ct-card bg-white rounded-2xl border ${cardBorderColor} shadow-sm hover:shadow-md transition-shadow overflow-hidden flex flex-col justify-between`}
    >
      {/* Faixa superior do semáforo */}
      <div className={`h-1 w-full ${topBarColor}`} />

      <div className="p-4 space-y-3.5 flex-1 flex flex-col">
        {/* CABEÇALHO DO CARD */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <span
              className={`mt-1.5 w-2.5 h-2.5 rounded-full shrink-0 ${
                healthLevel === 'CRITICO'
                  ? 'bg-red-500 ring-4 ring-red-100'
                  : healthLevel === 'ATENCAO'
                  ? 'bg-amber-400 ring-4 ring-amber-100'
                  : 'bg-emerald-500 ring-4 ring-emerald-100'
              }`}
              title={
                healthLevel === 'CRITICO'
                  ? 'Crítico — requer ação imediata'
                  : healthLevel === 'ATENCAO'
                  ? 'Atenção — monitorar hoje'
                  : 'Saudável'
              }
            />

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3
                  className="font-extrabold text-zinc-950 text-sm truncate leading-tight"
                  title={item.name}
                >
                  {item.name}
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[11px] text-zinc-500">
                {item.manager_name && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-zinc-100 border border-zinc-200 text-zinc-800 font-bold text-[10px]">
                    <User className="w-2.5 h-2.5 text-zinc-500" />
                    <span>{item.manager_name}</span>
                  </span>
                )}
                {item.business_name && (
                  <>
                    <span className="font-medium text-zinc-600 truncate max-w-[140px]">
                      {item.business_name}
                    </span>
                    <span>•</span>
                  </>
                )}
                <span className="font-mono text-zinc-400">{item.id}</span>
              </div>
            </div>
          </div>

          {/* Status Meta */}
          <div className="flex items-center gap-1 shrink-0">
            {item.account_status === 1 ? (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                Ativa
              </span>
            ) : statusInfo.severity === 'CRITICO' ? (
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-50 text-red-700 border border-red-200"
                title={statusInfo.disableReasonLabel}
              >
                {statusInfo.label}
              </span>
            ) : (
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200"
                title={statusInfo.disableReasonLabel}
              >
                {statusInfo.label}
              </span>
            )}
          </div>
        </div>

        {/* MOTIVOS DE ALERTA */}
        {reasons.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {reasons.slice(0, 3).map((reason, idx) => (
              <span
                key={`${reason.code}_${idx}`}
                title={reason.detail || reason.label}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                  reason.level === 'CRITICO'
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {reason.label}
              </span>
            ))}
          </div>
        )}

        {/* DIAGNÓSTICO VISÍVEL DE ERRO DE SINCRONIZAÇÃO */}
        {item.sync_error && (
          <div className="rounded-lg px-2.5 py-1.5 bg-amber-50/90 border border-amber-200/90 text-[11px] text-amber-900 flex items-start gap-1.5 leading-snug">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
            <span className="min-w-0 break-words">{item.sync_error}</span>
          </div>
        )}

        {/* MÉTRICAS BASE (3 BLOCOS COMPACTOS) */}
        <div className="grid grid-cols-3 gap-2">
          {/* Bloco 1: Investimento */}
          <div className="bg-zinc-50 border border-zinc-100 rounded-xl p-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">
              Investido
            </div>
            <div className="mt-1 font-black text-zinc-950 text-sm truncate">
              {formatCurrency(item.spend)}
            </div>
            <div
              className={`mt-0.5 text-[10px] truncate ${
                zeroToday ? 'text-rose-600 font-bold' : 'text-zinc-500'
              }`}
            >
              Hoje: {formatCurrency(item.spend_today ?? 0)}
            </div>
            {(item.avg_daily_spend_7d ?? 0) > 0 && (
              <div className="text-[10px] text-zinc-400 truncate">
                7d: {formatCurrency(item.avg_daily_spend_7d)}/d
              </div>
            )}
          </div>

          {/* Bloco 2: Leads & CPL (Leads reais do Goals quando disponível, ou campanhas de conversão da Meta) */}
          <div
            className="bg-zinc-50 border border-zinc-100 rounded-xl p-2.5"
            title={
              isGoalsLeads
                ? `CPL Real (Leads do Goals • Funil de Vendas por SDR): ${formatCurrency(
                    item.conversion_spend ?? 0
                  )} ÷ ${formatNumber(item.resultsCount)} leads${
                    goalsLeadsDailyStr ? `\nLeads dia a dia: ${goalsLeadsDailyStr}` : ''
                  }${
                    item.meta_results_count !== undefined
                      ? `\nMeta Ads no período: ${formatNumber(item.meta_results_count)} conv.`
                      : ''
                  }${
                    (item.profile_traffic_spend ?? 0) > 0
                      ? `\nExclui ${formatCurrency(item.profile_traffic_spend)} de visitas ao perfil/tráfego`
                      : ''
                  }`
                : (item.conversion_spend ?? 0) > 0
                ? `CPL exclusivo de campanhas de conversão: ${formatCurrency(item.conversion_spend)} ÷ ${formatNumber(item.resultsCount)} resultado(s)${
                    (item.leads ?? 0) > 0 && item.conversas > 0
                      ? ` (${formatNumber(item.leads ?? 0)} leads/contatos + ${formatNumber(item.conversas)} conv.)`
                      : ''
                  }${
                    (item.profile_traffic_spend ?? 0) > 0
                      ? ` • Exclui ${formatCurrency(item.profile_traffic_spend)} de visitas ao perfil/tráfego`
                      : ''
                  }`
                : 'CPL calculado somente sobre campanhas de conversão (leads, contatos no site e conversas iniciadas)'
            }
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">
                CPL Conv.
              </span>
              {item.status_meta_percent !== null && (
                <span
                  className={`text-[9px] font-extrabold px-1 py-0.2 rounded ${
                    item.status_meta_percent <= 0
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-red-100 text-red-700'
                  }`}
                >
                  {item.status_meta_percent > 0 ? '+' : ''}
                  {item.status_meta_percent.toFixed(0)}%
                </span>
              )}
            </div>

            <div
              className={`mt-1 font-black text-sm truncate ${
                cplAboveMeta
                  ? 'text-red-600'
                  : item.meta_cpl && item.cpl && item.cpl <= item.meta_cpl
                  ? 'text-emerald-600'
                  : 'text-zinc-950'
              }`}
            >
              {item.cpl !== null && item.cpl > 0 ? formatCurrency(item.cpl) : '—'}
            </div>

            <div className="mt-0.5 flex items-center gap-1 text-[10px] text-zinc-600 truncate">
              {item.resultsCount > 0 ? (
                <>
                  {item.resultsType === 'leads' ? (
                    <Target className="w-2.5 h-2.5 text-sky-600 shrink-0" />
                  ) : item.resultsType === 'conversas' ? (
                    <MessageSquare className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                  ) : (
                    <Instagram className="w-2.5 h-2.5 text-purple-600 shrink-0" />
                  )}
                  <span className="truncate">
                    <strong className="text-zinc-800">{formatNumber(item.resultsCount)}</strong>{' '}
                    {item.resultsType === 'leads'
                      ? 'leads'
                      : item.resultsType === 'conversas'
                      ? 'conv.'
                      : 'vis.'}
                  </span>
                  {isGoalsLeads && (
                    <span
                      className="px-1 py-0.2 rounded bg-lime-100 text-lime-800 border border-lime-300 text-[8px] font-extrabold uppercase tracking-tight shrink-0"
                      title="Leads reais do Funil de Vendas por SDR no Goals"
                    >
                      Goals
                    </span>
                  )}
                </>
              ) : (
                <span className="text-zinc-400">
                  {isGoalsLeads
                    ? '0 leads'
                    : (item.conversion_campaigns_count ?? 0) > 0
                    ? '0 conv.'
                    : 'Sem conv.'}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => onOpenConfig(item, 'meta_cpl')}
              className="text-[10px] text-zinc-400 hover:text-zinc-900 font-medium transition-colors truncate block cursor-pointer"
              title="Clique para editar meta de CPL"
            >
              {item.meta_cpl ? `Meta: ${formatCurrency(item.meta_cpl)}` : '+ Meta CPL'}
            </button>
          </div>

          {/* Bloco 3: Seguidores & CPS */}
          <div
            className="bg-zinc-50 border border-zinc-100 rounded-xl p-2.5"
            title={
              item.followers_from_profile_campaigns
                ? `CPS exclusivo de campanhas de perfil/seguidores: ${formatCurrency(item.profile_traffic_spend ?? 0)} ÷ ${formatNumber(item.followers_gained ?? 0)} seg.${
                    item.followers_total_all && item.followers_total_all > (item.followers_gained ?? 0)
                      ? ` • Total geral na conta: ${formatNumber(item.followers_total_all)} seg.`
                      : ''
                  } • Base: ${formatCurrency(effectiveMetaCps)}`
                : (item.followers_gained ?? 0) > 0
                ? `${formatNumber(item.followers_gained ?? 0)} seguidores bônus vindos de campanhas de conversão (sem campanha dedicada de perfil/seguidores para calcular CPS)`
                : `Nenhum seguidor atribuído pela Meta no período • Base: ${formatCurrency(effectiveMetaCps)}`
            }
          >
            <div className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">
              CPS
            </div>
            <div
              className={`mt-1 font-black text-sm truncate ${
                cpsAboveMeta
                  ? 'text-amber-600'
                  : item.cps != null && item.cps <= effectiveMetaCps
                  ? 'text-emerald-600'
                  : 'text-zinc-950'
              }`}
            >
              {item.followers_from_profile_campaigns && item.cps != null
                ? formatCurrency(item.cps)
                : '—'}
            </div>
            <div className="mt-0.5 flex items-center gap-1 text-[10px] text-zinc-500 truncate">
              {(item.followers_gained ?? 0) > 0 ? (
                <>
                  <UserPlus className="w-2.5 h-2.5 text-pink-500 shrink-0" />
                  <span>
                    <strong className="text-zinc-800">{formatNumber(item.followers_gained)}</strong> seg.
                  </span>
                </>
              ) : (
                <span className="text-zinc-400">0 seg.</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onOpenConfig(item, 'general')}
              className="text-[10px] text-zinc-400 hover:text-zinc-900 font-medium transition-colors truncate block cursor-pointer"
              title="Clique para ajustar a meta de CPS deste cliente"
            >
              {item.followers_from_profile_campaigns
                ? `Base: ${formatCurrency(effectiveMetaCps)}`
                : (item.followers_gained ?? 0) > 0
                ? 'Sem camp. perfil'
                : `Base: ${formatCurrency(effectiveMetaCps)}`}
            </button>
          </div>
        </div>

        {/* SAÚDE DO INVESTIMENTO (GATILHO LEVE PARA TOGGLE SIDE PANEL — SOMENTE OPERAÇÕES NO GOALS) */}
        {item.investment_health && onOpenInvestmentHealth && (() => {
          const ih = item.investment_health;
          const hasGapAlert = ih.gap_level === 'ATENCAO' || ih.gap_level === 'ALERTA';
          const ihDot =
            ih.level === 'CRITICO'
              ? 'bg-red-500'
              : ih.level === 'ATENCAO'
              ? 'bg-amber-400'
              : ih.level === 'OTIMO'
              ? 'bg-emerald-600'
              : 'bg-emerald-500';
          const ihPill =
            ih.level === 'CRITICO'
              ? 'bg-red-100/90 text-red-700 border-red-200'
              : ih.level === 'ATENCAO'
              ? 'bg-amber-100/90 text-amber-800 border-amber-200'
              : ih.level === 'OTIMO'
              ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
              : 'bg-emerald-100/90 text-emerald-700 border-emerald-200';
          const ihBtnTone = isInvestmentHealthOpen
            ? 'bg-zinc-900 border-zinc-900 text-white shadow-sm'
            : ih.level === 'CRITICO'
            ? 'bg-red-50/40 hover:bg-red-50/80 border-red-200/80 hover:border-red-300 text-zinc-900'
            : ih.level === 'ATENCAO'
            ? 'bg-amber-50/40 hover:bg-amber-50/80 border-amber-200/80 hover:border-amber-300 text-zinc-900'
            : 'bg-emerald-50/35 hover:bg-emerald-50/75 border-emerald-200/80 hover:border-emerald-300 text-zinc-900';

          return (
            <button
              type="button"
              onClick={() => onOpenInvestmentHealth(item)}
              className={`w-full rounded-xl px-3 py-2 border flex items-center justify-between gap-2 transition-all cursor-pointer group ${ihBtnTone}`}
              title={`Saúde do Investimento (Este mês • ${ih.snapshot.month_label}): ${ih.level_label} (ROAS ${ih.roas_actual.toFixed(2).replace('.', ',')}x). Clique para abrir detalhes e sugestão de orçamento.`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full shrink-0 ${ihDot}`} />
                <span
                  className={`text-[11px] font-bold truncate ${
                    isInvestmentHealthOpen ? 'text-white' : 'text-zinc-800'
                  }`}
                >
                  Saúde do Investimento
                </span>
              </span>

              <span className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold border ${
                    isInvestmentHealthOpen
                      ? 'bg-white/15 text-brand-neon border-white/20'
                      : ihPill
                  }`}
                >
                  {ih.level_label} · {ih.roas_actual.toFixed(2).replace('.', ',')}x
                </span>
                {hasGapAlert && (
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[9px] font-extrabold border ${
                      isInvestmentHealthOpen
                        ? 'bg-amber-400/20 text-amber-200 border-amber-300/30'
                        : 'bg-amber-100/90 text-amber-800 border-amber-200'
                    }`}
                    title={ih.gap_label}
                  >
                    GAP
                  </span>
                )}
                <ChevronRight
                  className={`w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5 ${
                    isInvestmentHealthOpen ? 'text-brand-neon' : 'text-zinc-400'
                  }`}
                />
              </span>
            </button>
          );
        })()}

        {/* FAIXA DE PAGAMENTO & SALDO PRÉ-PAGO / CARTÃO */}
        {item.is_prepay_account ? (
          <div
            className={`rounded-xl p-3 border space-y-2 ${
              !item.is_hybrid_payment && prepayCritical
                ? 'bg-red-50/70 border-red-200'
                : !item.is_hybrid_payment && prepayWarn
                ? 'bg-amber-50/70 border-amber-200'
                : 'bg-zinc-50 border-zinc-200/80'
            }`}
            title={
              `Saldo líquido real p/ anúncios: ${formatCurrency(item.net_available_balance ?? item.balance)}` +
              (item.balance_source === 'meta_display' && item.balance > 0
                ? `\nSaldo bruto na Meta: ${formatCurrency(item.balance)} (${item.funding_source_details?.display_string || item.payment_label || 'Pré-pago'})`
                : `\nVistoria Meta: ${item.funding_source_details?.display_string || item.payment_label || 'Pré-pago'}`) +
              ((item.estimated_tax_reserve ?? 0) > 0
                ? `\nImpostos Meta (12,15% — ISS 2,9% + PIS/COFINS 9,25%): -${formatCurrency(item.estimated_tax_reserve)}`
                : '') +
              ((item.pending_cycle_tax ?? 0) > 0
                ? ` (inclui ${formatCurrency(item.pending_cycle_tax)} de imposto em aberto do ciclo)`
                : '') +
              ((item.spend_cap ?? 0) > 0
                ? `\nLimite conta: ${formatCurrency(item.spend_cap)} (gasto: ${formatCurrency(item.amount_spent)})`
                : '') +
              `\nRitmo: ${formatCurrency(item.daily_budget)}/dia mídia` +
              (item.gross_daily_burn_rate
                ? ` (${formatCurrency(item.gross_daily_burn_rate)}/dia bruto c/ imposto)`
                : '') +
              ` • Campanhas ativas: ${item.active_campaigns_count ?? 0}`
            }
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-100/90 text-amber-900 border border-amber-200">
                <Wallet className="w-3 h-3" />
                <span>{item.payment_label || 'Pré-pago (PIX/Boleto)'}</span>
              </span>

              {!item.is_hybrid_payment && (prepayCritical || prepayWarn) && (
                <button
                  type="button"
                  onClick={() => onCopyRecharge(item)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-white border border-zinc-300 hover:border-zinc-900 text-zinc-800 shadow-sm transition-colors cursor-pointer"
                  title="Copiar aviso de recarga para WhatsApp"
                >
                  {isCopiedCharge ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600" />
                      <span className="text-emerald-700">Copiado!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Cobrar recarga</span>
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="flex items-baseline justify-between gap-2 text-xs">
              {item.balance_source === 'unavailable' ? (
                <span
                  className="text-zinc-500 text-[11px]"
                  title="A BM desta conta não liberou dados financeiros/saldo para o token atual"
                >
                  Saldo: <strong className="text-zinc-700 font-bold">Não liberado pela BM</strong>
                </span>
              ) : (
                <span className="text-zinc-600 truncate">
                  Saldo líq.:{' '}
                  <strong className="text-zinc-950 font-extrabold">
                    {formatCurrency(item.net_available_balance ?? item.balance)}
                  </strong>
                  {item.balance_source === 'meta_display' &&
                    item.net_available_balance != null &&
                    item.balance > 0 &&
                    Math.abs(item.balance - item.net_available_balance) >= 1 && (
                      <span className="text-[10px] text-zinc-400 ml-1">
                        (bruto {formatCurrency(item.balance)})
                      </span>
                    )}
                </span>
              )}
              <span
                className={`font-extrabold shrink-0 ${
                  item.balance_source === 'unavailable'
                    ? 'text-zinc-400 text-[11px]'
                    : !item.is_hybrid_payment && prepayCritical
                    ? 'text-red-600'
                    : !item.is_hybrid_payment && prepayWarn
                    ? 'text-amber-700'
                    : 'text-emerald-600'
                }`}
              >
                {item.balance_source === 'unavailable'
                  ? 'Sem permissão fin.'
                  : item.remaining_days !== null
                  ? item.remaining_days >= 99
                    ? '> 30 dias'
                    : item.remaining_days <= 0
                    ? 'Saldo zerado'
                    : `~${item.remaining_days.toFixed(1)} dias`
                  : 'Sem ritmo'}
              </span>
            </div>

            <div className="w-full bg-zinc-200/80 rounded-full h-1.5 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  !item.is_hybrid_payment && prepayCritical
                    ? 'bg-red-500'
                    : !item.is_hybrid_payment && prepayWarn
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
                }`}
                style={{
                  width: `${Math.min(
                    100,
                    Math.max(
                      item.remaining_days && item.remaining_days > 0 ? 8 : 3,
                      ((item.remaining_days ?? 0) / Math.max(7, threshold * 2)) * 100
                    )
                  )}%`
                }}
              />
            </div>
          </div>
        ) : (
          <div
            className={`rounded-xl px-3 py-2.5 border flex items-center justify-between gap-2 ${
              item.account_status === 3 ||
              (item.spend_cap_remaining !== null &&
                item.spend_cap_remaining !== undefined &&
                item.spend_cap_remaining <= 1)
                ? 'bg-red-50/70 border-red-200'
                : 'bg-sky-50/50 border-sky-200/70'
            }`}
            title={
              `Vistoria Meta: ${item.funding_source_details?.display_string || item.payment_label || 'Pós-pago (Cartão)'}` +
              (item.postpay_unpaid_balance && item.postpay_unpaid_balance > 0
                ? ` • Fatura atual: ${formatCurrency(item.postpay_unpaid_balance)}`
                : '') +
              ((item.spend_cap ?? 0) > 0 && item.spend_cap_remaining != null
                ? ` • Limite restante: ${formatCurrency(item.spend_cap_remaining)} de ${formatCurrency(item.spend_cap)}`
                : '') +
              (!item.funding_source_details
                ? ' • (Detalhes do cartão não liberados pela BM; confirmado como pós-pago pela Meta)'
                : '') +
              ` • Campanhas ativas: ${item.active_campaigns_count ?? 0}`
            }
          >
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-sky-900 min-w-0">
              <CreditCard className="w-3.5 h-3.5 text-sky-600 shrink-0" />
              <span className="truncate">{item.payment_label || 'Pós-pago (Cartão)'}</span>
            </span>
            <span
              className={`text-[10px] font-semibold shrink-0 ${
                item.account_status === 3 ||
                (item.spend_cap_remaining !== null &&
                  item.spend_cap_remaining !== undefined &&
                  item.spend_cap_remaining <= 1)
                  ? 'text-red-600 font-bold'
                  : 'text-sky-700/80'
              }`}
            >
              {item.account_status === 3
                ? item.postpay_unpaid_balance && item.postpay_unpaid_balance > 0
                  ? `Pendente: ${formatCurrency(item.postpay_unpaid_balance)}`
                  : 'Cobrança pendente'
                : (item.spend_cap ?? 0) > 0 && item.spend_cap_remaining != null
                ? item.spend_cap_remaining <= 1
                  ? 'Limite atingido'
                  : `Limite: ${formatCurrency(item.spend_cap_remaining)}`
                : 'Automático'}
            </span>
          </div>
        )}

        {/* RODAPÉ DO CARD — AÇÕES RÁPIDAS */}
        <div className="pt-2 mt-auto border-t border-zinc-100 flex items-center gap-2">
          <a
            href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${item.id}`}
            target="_blank"
            rel="noreferrer"
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-zinc-50 hover:bg-zinc-100 text-zinc-700 hover:text-zinc-950 border border-zinc-200 transition-colors"
            title="Abrir no Gerenciador de Anúncios da Meta"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Abrir no Gerenciador</span>
          </a>

          {onRefreshAccount && (
            <button
              type="button"
              onClick={() => onRefreshAccount(item)}
              disabled={isRefreshing}
              className="p-2 rounded-xl bg-zinc-50 hover:bg-zinc-100 border border-zinc-200 text-zinc-600 hover:text-zinc-950 transition-colors cursor-pointer disabled:opacity-50"
              title="Atualizar saldo e métricas desta conta agora na Meta API"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-zinc-900' : ''}`}
              />
            </button>
          )}

          <button
            type="button"
            onClick={() => onOpenConfig(item, 'general')}
            className="p-2 rounded-xl bg-zinc-50 hover:bg-zinc-100 border border-zinc-200 text-zinc-600 hover:text-zinc-950 transition-colors cursor-pointer"
            title="Configurar projeto (gestor, metas, pagamento e alerta de saldo)"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
});

AccountHealthCard.displayName = 'AccountHealthCard';
