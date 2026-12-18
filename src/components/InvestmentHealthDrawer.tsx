import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  ExternalLink,
  Flame,
  Info,
  RefreshCw,
  Sliders,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
  User,
  Wallet,
  X
} from 'lucide-react';
import { MetaAccountCarteiraItem, SimulationPresetId } from '../types/meta';
import {
  buildSimulationActionPlan,
  ROAS_MIN_ATTENTION,
  ROAS_MIN_GREAT,
  ROAS_MIN_HEALTHY
} from '../services/investmentHealthEngine';
import { formatCurrency, formatNumber } from '../utils/formatters';

export interface InvestmentHealthDrawerProps {
  item: MetaAccountCarteiraItem | null;
  isHydratingMtd?: boolean;
  onRefreshMtd?: (item: MetaAccountCarteiraItem) => void;
  onClose: () => void;
}

function formatRoas(value: number): string {
  return `${value.toFixed(2).replace('.', ',')}x`;
}

function formatPct(value: number, showPlus = false): string {
  const prefix = showPlus && value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(1).replace('.', ',')}%`;
}

export const InvestmentHealthDrawer: React.FC<InvestmentHealthDrawerProps> = ({
  item,
  isHydratingMtd = false,
  onRefreshMtd,
  onClose
}) => {
  // Mantém o item montado durante os 260ms de saída para animação suave ao abrir e fechar
  const [renderedItem, setRenderedItem] = useState<MetaAccountCarteiraItem | null>(item);
  const [isVisible, setIsVisible] = useState<boolean>(false);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    if (item && item.investment_health) {
      setRenderedItem(item);
      let raf1 = 0;
      let raf2 = 0;
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setIsVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    }

    setIsVisible(false);
    closeTimerRef.current = window.setTimeout(() => {
      setRenderedItem(null);
      closeTimerRef.current = null;
    }, 310);

    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [item]);

  const activeItem = item?.investment_health ? item : renderedItem;
  const assessment = activeItem?.investment_health ?? null;

  // Estado das simulações (-20%, -30%, Buscar ROAS 7x / 9x / 12x, Meta de Verba) + slider livre
  const hasBudgetOverrun = Boolean(
    assessment &&
      assessment.snapshot.investment_meta > 0 &&
      assessment.investment_pct_projected > 105
  );

  const defaultPreset: SimulationPresetId =
    assessment?.level === 'CRITICO'
      ? 'seek_7x'
      : assessment?.level === 'ATENCAO'
      ? 'seek_9x'
      : hasBudgetOverrun
      ? 'fit_budget'
      : assessment?.level === 'SAUDAVEL'
      ? 'seek_12x'
      : 'cut_20';

  const [selectedPreset, setSelectedPreset] = useState<SimulationPresetId>(defaultPreset);
  const [customCutPct, setCustomCutPct] = useState<number>(20);

  useEffect(() => {
    setSelectedPreset(defaultPreset);
  }, [defaultPreset, activeItem?.id]);

  const simPlan = useMemo(() => {
    if (!assessment) return null;
    return buildSimulationActionPlan(
      assessment,
      selectedPreset,
      customCutPct,
      activeItem?.monthly_consultas
    );
  }, [assessment, selectedPreset, customCutPct, activeItem?.monthly_consultas]);

  // Fecha no ESC e trava o scroll do dashboard ao fundo enquanto o painel está aberto
  useEffect(() => {
    if (!item || !item.investment_health) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [item, onClose]);

  if (!activeItem || !assessment) return null;

  const { snapshot } = assessment;

  // Cores semânticas por nível de ROAS
  const levelStyles =
    assessment.level === 'CRITICO'
      ? {
          bar: 'bg-red-500',
          badge: 'bg-red-50 text-red-700 border-red-200',
          number: 'text-red-600',
          dot: 'bg-red-500',
          softBg: 'bg-red-50/60 border-red-200/90'
        }
      : assessment.level === 'ATENCAO'
      ? {
          bar: 'bg-amber-400',
          badge: 'bg-amber-50 text-amber-800 border-amber-200',
          number: 'text-amber-600',
          dot: 'bg-amber-400',
          softBg: 'bg-amber-50/60 border-amber-200/90'
        }
      : assessment.level === 'OTIMO'
      ? {
          bar: 'bg-emerald-600',
          badge: 'bg-emerald-100 text-emerald-800 border-emerald-300',
          number: 'text-emerald-700',
          dot: 'bg-emerald-600',
          softBg: 'bg-emerald-50/70 border-emerald-200'
        }
      : {
          bar: 'bg-emerald-500',
          badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
          number: 'text-emerald-600',
          dot: 'bg-emerald-500',
          softBg: 'bg-emerald-50/60 border-emerald-200'
        };

  // Posição do marcador na régua visual de ROAS (0x → 15x)
  const roasScaleMax = 15;
  const roasMarkerPct = Math.min(100, Math.max(2, (assessment.roas_actual / roasScaleMax) * 100));

  const simRoasColor =
    simPlan && simPlan.projected_roas_this_month >= ROAS_MIN_GREAT
      ? 'text-emerald-700'
      : simPlan && simPlan.projected_roas_this_month >= ROAS_MIN_HEALTHY
      ? 'text-emerald-600'
      : simPlan && simPlan.projected_roas_this_month >= ROAS_MIN_ATTENTION
      ? 'text-amber-600'
      : 'text-red-600';

  const syncedDateFormatted = (() => {
    try {
      const d = new Date(snapshot.synced_at);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '';
    }
  })();

  const simulationPresets: Array<{ id: SimulationPresetId; label: string }> =
    assessment.level === 'CRITICO'
      ? [
          { id: 'cut_20', label: '-20%' },
          { id: 'cut_30', label: '-30%' },
          { id: 'seek_7x', label: 'Buscar ROAS 7x' },
          { id: 'seek_9x', label: 'Buscar ROAS 9x' }
        ]
      : assessment.level === 'ATENCAO'
      ? [
          { id: 'cut_20', label: '-20%' },
          { id: 'cut_30', label: '-30%' },
          { id: 'seek_9x', label: 'Buscar ROAS 9x' },
          { id: 'seek_12x', label: 'Buscar ROAS 12x' }
        ]
      : [
          { id: 'cut_20', label: '-20%' },
          { id: 'cut_30', label: '-30%' },
          ...(assessment.level === 'SAUDAVEL'
            ? [{ id: 'seek_12x' as const, label: 'Buscar ROAS 12x' }]
            : []),
          ...(hasBudgetOverrun
            ? [{ id: 'fit_budget' as const, label: 'Meta de Verba' }]
            : [])
        ];

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-end ${
        isVisible ? 'pointer-events-auto' : 'pointer-events-none'
      }`}
    >
      {/* Backdrop escuro + dessaturação com fade suave ao abrir e fechar */}
      <div
        className={`fixed inset-0 bg-zinc-950/55 backdrop-blur-[1px] backdrop-saturate-[0.35] cursor-pointer transition-opacity duration-300 ease-out ${
          isVisible ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Side Panel com transição suave de entrada e saída */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Saúde do Investimento — ${activeItem.name}`}
        className={`relative z-10 w-full max-w-[540px] h-full bg-white border-l border-zinc-200 shadow-2xl flex flex-col overflow-hidden transform transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isVisible ? 'translate-x-0 opacity-100' : 'translate-x-full opacity-95'
        }`}
      >
        {/* Faixa superior de status */}
        <div className={`h-1.5 w-full shrink-0 ${levelStyles.bar}`} />

        {/* HEADER FIXO */}
        <div className="px-5 py-4 border-b border-zinc-200/90 bg-white shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 mb-1">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-500">
                  Saúde do Investimento
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100 text-zinc-700 border border-zinc-200">
                  Este mês • {snapshot.month_label}
                </span>
                <span className="px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-lime-100 text-lime-800 border border-lime-300">
                  Goals
                </span>
              </div>

              <h2 className="text-base font-black text-zinc-950 truncate leading-tight">
                {activeItem.name}
              </h2>

              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                {activeItem.manager_name && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-zinc-100 border border-zinc-200 text-zinc-700 font-semibold text-[10px]">
                    <User className="w-2.5 h-2.5 text-zinc-500" />
                    {activeItem.manager_name}
                  </span>
                )}
                <span className="font-mono text-zinc-400">{activeItem.id}</span>
                <span>•</span>
                <span>
                  Dia {Math.round(assessment.days_elapsed)}/{assessment.days_in_month} (
                  {assessment.days_remaining}d restantes)
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-extrabold border ${levelStyles.badge}`}
              >
                <span className={`w-2 h-2 rounded-full ${levelStyles.dot}`} />
                {assessment.level_label}
              </span>

              {onRefreshMtd && (
                <button
                  type="button"
                  onClick={() => onRefreshMtd(activeItem)}
                  disabled={isHydratingMtd}
                  className="p-1.5 rounded-xl bg-zinc-50 hover:bg-zinc-100 border border-zinc-200 text-zinc-600 hover:text-zinc-950 transition-colors cursor-pointer disabled:opacity-50"
                  title="Sincronizar dados ao vivo deste mês na Meta API"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isHydratingMtd ? 'animate-spin' : ''}`} />
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-xl bg-zinc-50 hover:bg-zinc-100 border border-zinc-200 text-zinc-500 hover:text-zinc-950 transition-colors cursor-pointer"
                title="Fechar painel (ESC)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* CONTEÚDO ROLÁVEL */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 bg-zinc-50/40">
          {/* ============================================================== */}
          {/* CRITÉRIO 1: ROAS (PESO PRINCIPAL)                              */}
          {/* ============================================================== */}
          <section className="bg-white rounded-2xl border border-zinc-200/90 p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="w-5 h-5 rounded-md bg-zinc-900 text-brand-neon text-[10px] font-black inline-flex items-center justify-center">
                  1
                </span>
                <h3 className="text-xs font-extrabold uppercase tracking-wide text-zinc-800">
                  ROAS do Mês
                </h3>
                <span className="text-[10px] font-semibold text-zinc-400">• Peso principal</span>
              </div>
              <span className="text-[11px] text-zinc-500">
                Projetado:{' '}
                <strong className="text-zinc-900">{formatRoas(assessment.roas_projected)}</strong>
              </span>
            </div>

            <div className="flex items-end justify-between gap-3">
              <div>
                <div className={`text-3xl font-black tracking-tight ${levelStyles.number}`}>
                  {formatRoas(assessment.roas_actual)}
                </div>
                <div className="text-[11px] text-zinc-500 mt-0.5">
                  Retorno est.:{' '}
                  <strong className="text-zinc-800">
                    {formatCurrency(assessment.estimated_total_revenue_mtd)}
                  </strong>{' '}
                  sobre{' '}
                  <strong className="text-zinc-800">
                    {formatCurrency(snapshot.investment_actual)}
                  </strong>
                </div>
              </div>
            </div>

            {/* Régua visual das faixas: <7x Crítico | 7–9x Atenção | 9–12x Saudável | 12x+ Ótimo */}
            <div className="pt-1">
              <div className="relative h-2.5 rounded-full overflow-hidden flex bg-zinc-100">
                <div
                  className="bg-red-400/85 h-full"
                  style={{ width: `${(ROAS_MIN_ATTENTION / roasScaleMax) * 100}%` }}
                  title="Crítico (< 7x)"
                />
                <div
                  className="bg-amber-400/90 h-full"
                  style={{
                    width: `${((ROAS_MIN_HEALTHY - ROAS_MIN_ATTENTION) / roasScaleMax) * 100}%`
                  }}
                  title="Atenção (7x – 8,99x)"
                />
                <div
                  className="bg-emerald-400/90 h-full"
                  style={{
                    width: `${((ROAS_MIN_GREAT - ROAS_MIN_HEALTHY) / roasScaleMax) * 100}%`
                  }}
                  title="Saudável (9x – 11,99x)"
                />
                <div className="bg-emerald-600 h-full flex-1" title="Ótimo (≥ 12x)" />
              </div>

              {/* Marcador atual */}
              <div className="relative h-3 mt-0.5">
                <div
                  className="absolute -translate-x-1/2 flex flex-col items-center"
                  style={{ left: `${roasMarkerPct}%` }}
                >
                  <div className="w-2.5 h-2.5 rounded-full bg-zinc-950 ring-2 ring-white shadow -mt-3.5" />
                </div>
                <div className="flex justify-between text-[9px] font-bold text-zinc-400 pt-0.5">
                  <span>0x</span>
                  <span style={{ position: 'absolute', left: '46.7%', transform: 'translateX(-50%)' }}>
                    7x Atenção
                  </span>
                  <span style={{ position: 'absolute', left: '60%', transform: 'translateX(-50%)' }}>
                    9x Saudável
                  </span>
                  <span style={{ position: 'absolute', left: '80%', transform: 'translateX(-50%)' }}>
                    12x Ótimo
                  </span>
                </div>
              </div>
            </div>

            {/* CAC de apoio (Consulta e Procedimento vs OKR) */}
            {(snapshot.cac_consulta_real || snapshot.cac_procedimento_real) && (
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-zinc-100">
                {snapshot.cac_consulta_real != null && (
                  <div className="bg-zinc-50 rounded-xl px-2.5 py-2 border border-zinc-100">
                    <div className="text-[10px] font-bold text-zinc-400">CAC Consulta</div>
                    <div className="text-xs font-black text-zinc-900 mt-0.5">
                      {formatCurrency(snapshot.cac_consulta_real)}
                    </div>
                    {snapshot.cac_consulta_okr != null && (
                      <div className="text-[10px] text-zinc-500">
                        OKR: {formatCurrency(snapshot.cac_consulta_okr)}
                      </div>
                    )}
                  </div>
                )}
                {snapshot.cac_procedimento_real != null && (
                  <div className="bg-zinc-50 rounded-xl px-2.5 py-2 border border-zinc-100">
                    <div className="text-[10px] font-bold text-zinc-400">CAC Procedimento</div>
                    <div className="text-xs font-black text-zinc-900 mt-0.5">
                      {formatCurrency(snapshot.cac_procedimento_real)}
                    </div>
                    {snapshot.cac_procedimento_okr != null && (
                      <div className="text-[10px] text-zinc-500">
                        OKR: {formatCurrency(snapshot.cac_procedimento_okr)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* ============================================================== */}
          {/* CRITÉRIO 2: CPL REAL vs META + DISTRIBUIÇÃO DA VERBA           */}
          {/* ============================================================== */}
          <section className="bg-white rounded-2xl border border-zinc-200/90 p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="w-5 h-5 rounded-md bg-zinc-200 text-zinc-800 text-[10px] font-black inline-flex items-center justify-center">
                  2
                </span>
                <h3 className="text-xs font-extrabold uppercase tracking-wide text-zinc-800">
                  CPL Real vs. Meta
                </h3>
                <span className="text-[10px] font-semibold text-zinc-400">• Peso leve</span>
              </div>

              {assessment.cpl_delta_pct !== null && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                    assessment.cpl_status === 'DENTRO'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : assessment.cpl_status === 'ACIMA'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-red-50 text-red-700 border-red-200'
                  }`}
                >
                  {assessment.cpl_delta_pct > 0 ? '+' : ''}
                  {assessment.cpl_delta_pct.toFixed(0)}% vs meta
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="bg-zinc-50 border border-zinc-100 rounded-xl p-2.5">
                <div className="text-[10px] font-bold uppercase text-zinc-400">CPL Real (Mês)</div>
                <div
                  className={`text-lg font-black mt-0.5 ${
                    assessment.cpl_status === 'DENTRO'
                      ? 'text-emerald-600'
                      : assessment.cpl_status === 'ALTO'
                      ? 'text-red-600'
                      : 'text-zinc-950'
                  }`}
                >
                  {assessment.mtd_cpl !== null ? formatCurrency(assessment.mtd_cpl) : '—'}
                </div>
                <div className="text-[10px] text-zinc-500 mt-0.5 flex items-center gap-1">
                  <Target className="w-3 h-3 text-sky-600 shrink-0" />
                  <span>
                    <strong>{formatNumber(assessment.mtd_leads)}</strong> leads (Goals)
                  </span>
                </div>
              </div>

              <div className="bg-zinc-50 border border-zinc-100 rounded-xl p-2.5">
                <div className="text-[10px] font-bold uppercase text-zinc-400">Meta de CPL</div>
                <div className="text-lg font-black text-zinc-950 mt-0.5">
                  {assessment.meta_cpl !== null ? formatCurrency(assessment.meta_cpl) : '—'}
                </div>
                <div className="text-[10px] text-zinc-500 mt-0.5">
                  {assessment.cpl_status === 'DENTRO'
                    ? 'Dentro do ideal'
                    : assessment.cpl_status === 'ACIMA'
                    ? 'Levemente acima'
                    : assessment.cpl_status === 'ALTO'
                    ? 'Acima do ideal'
                    : 'Sem meta cadastrada'}
                </div>
              </div>
            </div>

            {/* Diagnóstico Cruzado (ROAS × CPL × Verba) */}
            <div className={`rounded-xl p-3 border text-xs leading-relaxed ${levelStyles.softBg}`}>
              <div className="font-extrabold text-zinc-900 flex items-center gap-1.5">
                <Info className="w-3.5 h-3.5 shrink-0 text-zinc-700" />
                <span>{assessment.cross_diagnosis_title}</span>
              </div>
              <p className="mt-1 text-[11px] text-zinc-700">{assessment.cross_diagnosis_detail}</p>
            </div>
          </section>

          {/* ============================================================== */}
          {/* CRITÉRIO 3: GAP DE RITMO (INVESTIMENTO vs FAT. CONSULTAS)      */}
          {/* ============================================================== */}
          <section className="bg-white rounded-2xl border border-zinc-200/90 p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="w-5 h-5 rounded-md bg-zinc-200 text-zinc-800 text-[10px] font-black inline-flex items-center justify-center">
                  3
                </span>
                <h3 className="text-xs font-extrabold uppercase tracking-wide text-zinc-800">
                  GAP Investimento × Consultas
                </h3>
              </div>

              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                  assessment.gap_level === 'ALERTA'
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : assessment.gap_level === 'ATENCAO'
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : assessment.gap_level === 'CARENCIA' || assessment.gap_level === 'SEM_META'
                    ? 'bg-zinc-100 text-zinc-600 border-zinc-200'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                }`}
              >
                {assessment.gap_label}
              </span>
            </div>

            <div className="space-y-2.5">
              {/* Barra Investimento */}
              <div>
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-bold text-zinc-700">Investimento (Mês)</span>
                  <span className="text-[11px] text-zinc-500">
                    <strong className="text-zinc-950">
                      {formatCurrency(snapshot.investment_actual)}
                    </strong>{' '}
                    / {formatCurrency(snapshot.investment_meta)}{' '}
                    <span className="font-extrabold text-zinc-900">
                      ({formatPct(assessment.investment_pct_achieved)})
                    </span>
                  </span>
                </div>
                <div className="mt-1 h-2 bg-zinc-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-zinc-900 rounded-full"
                    style={{ width: `${Math.min(100, assessment.investment_pct_achieved)}%` }}
                  />
                </div>
                <div className="mt-0.5 flex justify-between text-[10px] text-zinc-400">
                  <span>
                    Projeção: {formatCurrency(snapshot.investment_projected)} (
                    {formatPct(assessment.investment_pct_projected)})
                  </span>
                  {snapshot.investment_expected_to_date > 0 && (
                    <span>Esperado até hoje: {formatCurrency(snapshot.investment_expected_to_date)}</span>
                  )}
                </div>
              </div>

              {/* Barra Fat. Consultas */}
              {snapshot.consultas_meta > 0 ? (
                <div>
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="font-bold text-zinc-700">Fat. Consultas (Recebido)</span>
                    <span className="text-[11px] text-zinc-500">
                      <strong className="text-zinc-950">
                        {formatCurrency(snapshot.consultas_revenue)}
                      </strong>{' '}
                      / {formatCurrency(snapshot.consultas_meta)}{' '}
                      <span
                        className={`font-extrabold ${
                          assessment.gap_level === 'ALERTA'
                            ? 'text-red-600'
                            : assessment.gap_level === 'ATENCAO'
                            ? 'text-amber-700'
                            : 'text-emerald-600'
                        }`}
                      >
                        ({formatPct(assessment.consultas_pct_achieved)})
                      </span>
                    </span>
                  </div>
                  <div className="mt-1 h-2 bg-zinc-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        assessment.gap_level === 'ALERTA'
                          ? 'bg-red-500'
                          : assessment.gap_level === 'ATENCAO'
                          ? 'bg-amber-400'
                          : 'bg-emerald-500'
                      }`}
                      style={{ width: `${Math.min(100, assessment.consultas_pct_achieved)}%` }}
                    />
                  </div>
                  <div className="mt-0.5 flex justify-between text-[10px] text-zinc-400">
                    <span>
                      Projeção: {formatCurrency(snapshot.consultas_projected)} (
                      {formatPct(assessment.consultas_pct_projected)})
                    </span>
                    <span>
                      Descolamento:{' '}
                      <strong className="text-zinc-700">
                        {assessment.gap_pp > 0 ? '+' : ''}
                        {assessment.gap_pp.toFixed(1).replace('.', ',')} p.p.
                      </strong>
                      {assessment.gap_brl_vs_pacing < 0
                        ? ` (${formatCurrency(assessment.gap_brl_vs_pacing)})`
                        : ''}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl bg-zinc-50 border border-zinc-200/80 px-3 py-2 text-[11px] text-zinc-600 leading-snug">
                  Operação sem meta de faturamento de consultas no OKR (avaliação gratuita ou foco em procedimentos).
                  {snapshot.consultas_revenue > 0 && (
                    <>
                      {' '}
                      Recebido em consultas no mês:{' '}
                      <strong className="text-zinc-900">
                        {formatCurrency(snapshot.consultas_revenue)}
                      </strong>
                      .
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Contexto A Receber & Total Vendido */}
            <div className="rounded-xl bg-zinc-50 border border-zinc-200/80 p-2.5 space-y-1.5">
              <div className="grid grid-cols-3 gap-2 text-[10px]">
                <div>
                  <div className="text-zinc-400 font-semibold">A Receber (mês)</div>
                  <div className="font-extrabold text-zinc-900">
                    {formatCurrency(snapshot.consultas_receivable_current)}
                  </div>
                </div>
                <div>
                  <div className="text-zinc-400 font-semibold">Próx. período</div>
                  <div className="font-extrabold text-zinc-700">
                    {formatCurrency(snapshot.consultas_receivable_next)}
                  </div>
                </div>
                <div>
                  <div className="text-zinc-400 font-semibold">Total Vendido</div>
                  <div className="font-extrabold text-emerald-700">
                    {formatCurrency(snapshot.consultas_total_sold)} (
                    {assessment.consultas_total_sold_pct.toFixed(0)}%)
                  </div>
                </div>
              </div>

              {assessment.planned_monthly_gap_brl > 0 && (
                <div className="pt-1.5 border-t border-zinc-200/70 text-[10px] text-zinc-500 leading-snug">
                  Fator de atenção (não altera o status): a meta mensal já prevê{' '}
                  <strong>{formatCurrency(assessment.planned_monthly_gap_brl)}</strong> de diferença
                  entre verba e consultas. Alerta dispara em <strong>-5 p.p.</strong> (atenção) e{' '}
                  <strong>-10 p.p.</strong> (GAP aberto).
                </div>
              )}
            </div>
          </section>

          {/* ============================================================== */}
          {/* BLOCO 4: SUGESTÃO DE REDUÇÃO / AJUSTE DE ORÇAMENTO + SIMULADOR */}
          {/* ============================================================== */}
          <section className="bg-white rounded-2xl border-2 border-zinc-900/90 p-4 shadow-sm space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {assessment.level === 'CRITICO' ||
                assessment.level === 'ATENCAO' ||
                hasBudgetOverrun ? (
                  <TrendingDown className="w-4 h-4 text-red-600" />
                ) : (
                  <TrendingUp className="w-4 h-4 text-emerald-600" />
                )}
                <h3 className="text-xs font-black uppercase tracking-wide text-zinc-950">
                  {assessment.level === 'CRITICO' || assessment.level === 'ATENCAO'
                    ? 'Sugestão de Redução de Orçamento'
                    : hasBudgetOverrun
                    ? 'Ajuste de Verba & Simulação de ROAS'
                    : 'Orçamento, Simulação & Escala'}
                </h3>
              </div>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-700">
                Atual: {formatCurrency(assessment.current_daily_pace)}/dia
              </span>
            </div>

            {/* Cenários Matemáticos 7x e 9x — mesma base (orçamento diário ideal) para leitura imediata */}
            {assessment.level === 'CRITICO' || assessment.level === 'ATENCAO' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {/* Cenário 7x */}
                {assessment.level === 'CRITICO' && (
                  <div className="rounded-xl p-3 bg-amber-50/70 border border-amber-200 flex flex-col justify-between gap-2">
                    <div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-extrabold uppercase text-amber-900">
                          Para ROAS 7x (Atenção)
                        </span>
                        <span className="text-[10px] font-bold text-amber-700">
                          -{assessment.target_7x.daily_reduction_pct_vs_current.toFixed(0)}%
                        </span>
                      </div>
                      <div className="mt-1 text-lg font-black text-zinc-950 leading-tight">
                        {assessment.estimated_total_revenue_projected > 0 ? (
                          <>
                            {formatCurrency(assessment.target_7x.sustainable_daily_budget)}
                            <span className="text-[11px] font-semibold text-zinc-500">/dia</span>
                          </>
                        ) : (
                          <span className="text-sm font-black text-amber-900">
                            Faturar {formatCurrency(assessment.target_7x.extra_revenue_needed_if_keep_spend)}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-semibold text-amber-800 mt-0.5">
                        {assessment.estimated_total_revenue_projected > 0
                          ? `Reduzir ${formatCurrency(assessment.target_7x.daily_reduction_vs_current)}/dia`
                          : 'Ainda sem faturamento registrado no mês'}
                      </div>
                    </div>

                    <div className="pt-2 border-t border-amber-200/70 space-y-0.5 text-[10px] text-zinc-600 leading-snug">
                      <div>
                        Teto do mês:{' '}
                        <strong className="text-zinc-900">
                          {formatCurrency(assessment.target_7x.max_monthly_spend)}
                        </strong>
                      </div>
                      {assessment.target_7x.achievable_this_month_by_cut_only ? (
                        <div>
                          Para fechar {snapshot.month_label} em 7x:{' '}
                          <strong className="text-amber-900">
                            máx. {formatCurrency(assessment.target_7x.recommended_daily_remaining)}/dia
                          </strong>{' '}
                          nos {assessment.days_remaining}d restantes.
                        </div>
                      ) : (
                        <div>
                          Mês já consumiu quase todo o teto 7x — aplicar como novo ritmo diário.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Cenário 9x */}
                <div
                  className={`rounded-xl p-3 bg-emerald-50/60 border border-emerald-200 flex flex-col justify-between gap-2 ${
                    assessment.level === 'ATENCAO' ? 'sm:col-span-2' : ''
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] font-extrabold uppercase text-emerald-900">
                        Para ROAS 9x (Saudável)
                      </span>
                      <span className="text-[10px] font-bold text-emerald-700">
                        -{assessment.target_9x.daily_reduction_pct_vs_current.toFixed(0)}%
                      </span>
                    </div>
                    <div className="mt-1 text-lg font-black text-zinc-950 leading-tight">
                      {assessment.estimated_total_revenue_projected > 0 ? (
                        <>
                          {formatCurrency(assessment.target_9x.sustainable_daily_budget)}
                          <span className="text-[11px] font-semibold text-zinc-500">/dia</span>
                        </>
                      ) : (
                        <span className="text-sm font-black text-emerald-900">
                          Faturar {formatCurrency(assessment.target_9x.extra_revenue_needed_if_keep_spend)}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] font-semibold text-emerald-800 mt-0.5">
                      {assessment.estimated_total_revenue_projected > 0
                        ? `Reduzir ${formatCurrency(assessment.target_9x.daily_reduction_vs_current)}/dia`
                        : 'Para atingir 9x mantendo a projeção de verba'}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-emerald-200/70 space-y-0.5 text-[10px] text-zinc-600 leading-snug">
                    <div>
                      Teto do mês:{' '}
                      <strong className="text-zinc-900">
                        {formatCurrency(assessment.target_9x.max_monthly_spend)}
                      </strong>
                    </div>
                    {assessment.target_9x.achievable_this_month_by_cut_only ? (
                      <div>
                        Para fechar {snapshot.month_label} em 9x:{' '}
                        <strong className="text-emerald-900">
                          máx. {formatCurrency(assessment.target_9x.recommended_daily_remaining)}/dia
                        </strong>{' '}
                        nos {assessment.days_remaining}d restantes.
                      </div>
                    ) : (
                      <div>
                        {snapshot.month_label} já usou{' '}
                        <strong>
                          {Math.min(
                            100,
                            Math.round(
                              (snapshot.investment_actual /
                                Math.max(1, assessment.target_9x.max_monthly_spend)) *
                                100
                            )
                          )}
                          %
                        </strong>{' '}
                        desse teto — aplicar p/ próximo ciclo (ou faturar{' '}
                        <strong>
                          +{formatCurrency(assessment.target_9x.extra_revenue_needed_if_keep_spend)}
                        </strong>{' '}
                        mantendo verba).
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {hasBudgetOverrun ? (
                  <div className="rounded-xl p-3 bg-amber-50/70 border border-amber-200 flex flex-col justify-between gap-2">
                    <div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-extrabold uppercase text-amber-900">
                          Estouro de Verba (+{(assessment.investment_pct_projected - 100).toFixed(0)}%)
                        </span>
                        <span className="text-[10px] font-bold text-amber-700">
                          +{formatCurrency(assessment.budget_cap_overrun_brl)}
                        </span>
                      </div>
                      <div className="mt-1 text-lg font-black text-zinc-950 leading-tight">
                        {formatCurrency(assessment.budget_cap_daily_remaining)}
                        <span className="text-[11px] font-semibold text-zinc-500">/dia restante</span>
                      </div>
                      <div className="text-[10px] font-semibold text-amber-800 mt-0.5">
                        Para fechar dentro da Meta ({formatCurrency(snapshot.investment_meta)})
                      </div>
                    </div>
                    <div className="pt-2 border-t border-amber-200/70 text-[10px] text-zinc-600 leading-snug">
                      Projeção atual em <strong>{formatCurrency(snapshot.investment_projected)}</strong>{' '}
                      ({assessment.investment_pct_projected.toFixed(0)}% da meta).
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl p-3 bg-emerald-50/70 border border-emerald-200 flex flex-col justify-between gap-2">
                    <div>
                      <div className="text-[10px] font-extrabold uppercase text-emerald-900 flex items-center gap-1">
                        <Sparkles className="w-3 h-3 text-emerald-600" />
                        Ritmo Saudável
                      </div>
                      <div className="mt-1 text-sm font-black text-emerald-900">
                        {assessment.scale_headroom_monthly_at_9x > 300
                          ? `Folga +${formatCurrency(assessment.scale_headroom_daily_at_9x)}/dia`
                          : 'Orçamento equilibrado'}
                      </div>
                    </div>
                    <div className="pt-2 border-t border-emerald-200/70 text-[10px] text-emerald-800 leading-snug">
                      {assessment.scale_headroom_monthly_at_9x > 300
                        ? `Margem de até +${formatCurrency(assessment.scale_headroom_monthly_at_9x)}/mês mantendo ROAS ≥ 9x.`
                        : 'Verba bem calibrada dentro da zona saudável.'}
                    </div>
                  </div>
                )}

                {assessment.level === 'SAUDAVEL' ? (
                  <div className="rounded-xl p-3 bg-emerald-50/60 border border-emerald-200 flex flex-col justify-between gap-2">
                    <div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-extrabold uppercase text-emerald-900">
                          Para ROAS 12x (Ótimo)
                        </span>
                        <span className="text-[10px] font-bold text-emerald-700">
                          -{assessment.target_12x.monthly_reduction_pct.toFixed(0)}% mês
                        </span>
                      </div>
                      <div className="mt-1 text-lg font-black text-zinc-950 leading-tight">
                        {formatCurrency(assessment.target_12x.sustainable_daily_budget)}
                        <span className="text-[11px] font-semibold text-zinc-500">/dia</span>
                      </div>
                      <div className="text-[10px] font-semibold text-emerald-800 mt-0.5">
                        Teto do mês: {formatCurrency(assessment.target_12x.max_monthly_spend)}
                      </div>
                    </div>
                    <div className="pt-2 border-t border-emerald-200/70 text-[10px] text-zinc-600 leading-snug">
                      Para fechar {snapshot.month_label} em 12x:{' '}
                      <strong className="text-emerald-900">
                        máx. {formatCurrency(assessment.target_12x.recommended_daily_remaining)}/dia
                      </strong>{' '}
                      nos {assessment.days_remaining}d restantes.
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl p-3 bg-emerald-50/70 border border-emerald-200 flex flex-col justify-between gap-2">
                    <div>
                      <div className="text-[10px] font-extrabold uppercase text-emerald-900 flex items-center gap-1">
                        <Sparkles className="w-3 h-3 text-emerald-600" />
                        Zona Ótima (≥ 12x)
                      </div>
                      <div className="mt-1 text-lg font-black text-emerald-700">
                        {formatRoas(assessment.roas_actual)}
                      </div>
                    </div>
                    <div className="pt-2 border-t border-emerald-200/70 text-[10px] text-emerald-800 leading-snug">
                      Operação acima de 12x. Use o simulador abaixo para testar ajustes de caixa ou meta de consultas.
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Simulador Interativo (disponível para TODAS as faixas: Crítico, Atenção, Saudável e Ótimo) */}
            {simPlan && (
              <div className="rounded-xl bg-zinc-50 border border-zinc-200 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-zinc-800">
                    <Sliders className="w-3.5 h-3.5 text-zinc-600" />
                    Simular redução nos próximos {assessment.days_remaining} dias
                  </span>
                  <span className="text-xs font-black text-zinc-950 bg-white px-2 py-0.5 rounded-md border border-zinc-200">
                    -{simPlan.cut_pct}%
                  </span>
                </div>

                {/* 4 Simulações Oficiais */}
                <div className="flex flex-wrap gap-1.5">
                  {simulationPresets.map(preset => {
                    const isActive = selectedPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setSelectedPreset(preset.id)}
                        className={`px-2.5 py-1.5 rounded-lg text-[10px] font-bold transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-zinc-900 text-brand-neon shadow-sm'
                            : 'bg-white border border-zinc-200 text-zinc-700 hover:border-zinc-400'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <input
                  type="range"
                  min={0}
                  max={75}
                  step={1}
                  value={simPlan.cut_pct}
                  onChange={e => {
                    setSelectedPreset('custom');
                    setCustomCutPct(Number(e.target.value));
                  }}
                  className="w-full accent-zinc-900 cursor-pointer"
                />

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                  <div className="bg-white rounded-lg p-2 border border-zinc-200/80">
                    <div className="text-[9px] font-bold uppercase text-zinc-400">Novo /dia</div>
                    <div className="text-xs font-black text-zinc-950 mt-0.5">
                      {formatCurrency(simPlan.new_daily_spend)}
                    </div>
                    <div className="text-[9px] text-rose-600 font-semibold">
                      -{formatCurrency(simPlan.daily_savings)}/d
                    </div>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-zinc-200/80">
                    <div className="text-[9px] font-bold uppercase text-zinc-400">
                      Economia {assessment.days_remaining}d
                    </div>
                    <div className="text-xs font-black text-emerald-700 mt-0.5">
                      {formatCurrency(simPlan.monthly_savings)}
                    </div>
                    <div className="text-[9px] text-zinc-500">
                      Mês: {formatCurrency(simPlan.projected_monthly_spend)}
                    </div>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-zinc-200/80">
                    <div className="text-[9px] font-bold uppercase text-zinc-400">ROAS est.</div>
                    <div className={`text-xs font-black mt-0.5 ${simRoasColor}`}>
                      {formatRoas(simPlan.projected_roas_this_month)}
                    </div>
                    <div className="text-[9px] text-zinc-500">
                      Próx. mês: {formatRoas(simPlan.projected_roas_full_month)}
                    </div>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-zinc-200/80">
                    <div className="text-[9px] font-bold uppercase text-zinc-400">
                      Meta p/ {simPlan.target_roas}x
                    </div>
                    <div className="text-xs font-black text-sky-700 mt-0.5">
                      {simPlan.consultas_per_day_for_target_roas.toFixed(1).replace('.', ',')}{' '}
                      cons./d
                    </div>
                    <div className="text-[9px] text-zinc-500">
                      Atual: {simPlan.current_consultas_per_day.toFixed(1).replace('.', ',')}/d
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Plano de Ação Dinâmico (Tráfego + Comercial + Caixa) vinculado à simulação selecionada */}
            {simPlan ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-500">
                    Plano de Ação • {simPlan.label} (-{simPlan.cut_pct}%)
                  </span>
                  <span className="text-[10px] font-semibold text-zinc-400">
                    Tráfego + Comercial
                  </span>
                </div>

                {simPlan.steps.map(step => {
                  const areaBadge =
                    step.area === 'TRAFEGO'
                      ? {
                          label: 'Tráfego',
                          cls: 'bg-zinc-900 text-brand-neon',
                          icon: <ArrowDownRight className="w-3 h-3" />
                        }
                      : step.area === 'COMERCIAL'
                      ? {
                          label: 'Comercial',
                          cls: 'bg-sky-100 text-sky-800 border border-sky-200',
                          icon: <Briefcase className="w-3 h-3" />
                        }
                      : {
                          label: 'Caixa',
                          cls: 'bg-amber-100 text-amber-800 border border-amber-200',
                          icon: <Wallet className="w-3 h-3" />
                        };

                  return (
                    <div
                      key={`${simPlan.preset_id}_${step.priority}`}
                      className="rounded-xl p-3 bg-zinc-50 border border-zinc-200/80 flex items-start gap-2.5"
                    >
                      <div
                        className={`w-5 h-5 rounded-full text-[10px] font-black shrink-0 flex items-center justify-center mt-0.5 ${
                          step.tone === 'critical'
                            ? 'bg-red-100 text-red-700'
                            : step.tone === 'warning'
                            ? 'bg-amber-100 text-amber-800'
                            : step.tone === 'positive'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-zinc-200 text-zinc-700'
                        }`}
                      >
                        {step.area === 'COMERCIAL' ? (
                          <Briefcase className="w-3 h-3" />
                        ) : step.area === 'CAIXA' ? (
                          <Wallet className="w-3 h-3" />
                        ) : step.tone === 'critical' ? (
                          <Flame className="w-3 h-3" />
                        ) : step.tone === 'positive' ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <ArrowDownRight className="w-3 h-3" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span
                              className={`px-1.5 py-0.2 rounded text-[9px] font-extrabold uppercase tracking-wide shrink-0 ${areaBadge.cls}`}
                            >
                              {areaBadge.label}
                            </span>
                            <span className="text-xs font-extrabold text-zinc-900">
                              {step.title}
                            </span>
                          </div>
                          <span className="px-1.5 py-0.5 rounded bg-white border border-zinc-200 text-[10px] font-bold text-zinc-700 shrink-0">
                            {step.metric_badge}
                          </span>
                        </div>
                        <p className="text-[11px] text-zinc-600 mt-1 leading-relaxed">
                          {step.detail}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-400">
                  Plano de Ação
                </div>
                {assessment.action_steps.map(step => (
                  <div
                    key={step.priority}
                    className="rounded-xl p-3 bg-zinc-50 border border-zinc-200/80 flex items-start gap-2.5"
                  >
                    <div
                      className={`w-5 h-5 rounded-full text-[10px] font-black shrink-0 flex items-center justify-center mt-0.5 ${
                        step.tone === 'positive'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-zinc-200 text-zinc-700'
                      }`}
                    >
                      {step.tone === 'positive' ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : (
                        <AlertTriangle className="w-3 h-3" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-xs font-extrabold text-zinc-900">{step.title}</span>
                        {step.impact_tag && (
                          <span className="px-1.5 py-0.5 rounded bg-white border border-zinc-200 text-[10px] font-bold text-zinc-700 shrink-0">
                            {step.impact_tag}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-zinc-600 mt-1 leading-relaxed">
                        {step.detail}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* RODAPÉ FIXO */}
        <div className="px-5 py-3 border-t border-zinc-200 bg-white flex items-center justify-between gap-3 shrink-0">
          <div className="text-[10px] text-zinc-400 truncate">
            {syncedDateFormatted ? `Goals atualizado em ${syncedDateFormatted}` : 'Dados MTD do Goals'}
          </div>
          <a
            href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${activeItem.id}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-zinc-900 hover:bg-zinc-800 text-brand-neon transition-colors shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Ajustar no Gerenciador</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </a>
        </div>
      </aside>
    </div>
  );
};
