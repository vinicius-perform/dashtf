import {
  AccountMtdMetaSnapshot,
  BudgetAdjustmentTarget,
  GoalsInvestmentSnapshot,
  InvestmentGapLevel,
  InvestmentHealthAssessment,
  InvestmentHealthLevel,
  SimulationActionPlan,
  SimulationPlanStep,
  SimulationPresetId
} from '../types/meta';
import { normalizeAccountId } from './metaCore';
import bundledGoalsSnapshotsJson from '../data/goalsInvestmentSnapshots.json';

const MTD_META_CACHE_KEY = 'dashtf_mtd_meta_breakdown_v1';

// Faixas oficiais da Saúde do Investimento (alinhadas com a operação)
export const ROAS_MIN_ATTENTION = 7; // < 7x Crítico | 7x–8,99x Atenção
export const ROAS_MIN_HEALTHY = 9; // 9x–11,99x Saudável
export const ROAS_MIN_GREAT = 12; // >= 12x Ótimo

// Faixas oficiais do GAP de Ritmo (% Fat. Consultas - % Investimento)
export const GAP_MIN_SPEND_PCT_CARENCIA = 15; // Ativa após 15% da verba do mês consumida
export const GAP_ATTENTION_PP = -5; // -5 p.p. a -10 p.p. -> Atenção inicial
export const GAP_ALERT_PP = -10; // < -10 p.p. -> GAP aberto

const PT_SHORT_MONTHS = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez'
];

export function getCurrentBrtMonthInfo(): {
  year: number;
  month: number;
  day: number;
  daysInMonth: number;
  todayIso: string;
  monthStartIso: string;
  monthKey: string;
  monthLabel: string;
} {
  const todayIso = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

  const [yStr, mStr, dStr] = todayIso.split('-');
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  const day = parseInt(dStr, 10);
  const daysInMonth = new Date(year, month, 0).getDate();
  const monthKey = `${yStr}-${mStr}`;
  const monthLabel = `${PT_SHORT_MONTHS[month - 1] || mStr}/${year}`;

  return {
    year,
    month,
    day,
    daysInMonth,
    todayIso,
    monthStartIso: `${monthKey}-01`,
    monthKey,
    monthLabel
  };
}

// ============================================================================
// BASE DE SNAPSHOTS DO GOALS PARA TODOS OS CLIENTES COMERCIAIS (MTD)
// - Carga instantânea (0ms) de todos os projetos comerciais coletados do Goals
// - Sobrescrita automaticamente quando `account_settings.investment_health`
//   estiver mais recente no Supabase (atualizado 2x/dia pelo agente em nuvem).
// ============================================================================
const BUNDLED_GOALS_INVESTMENT_SNAPSHOTS = bundledGoalsSnapshotsJson as Record<
  string,
  GoalsInvestmentSnapshot
>;

// Fallback MTD de Meta Ads para contas que ainda não tiveram o mês inteiro aberto no filtro do topo
// (sempre sobrescrito pelos dados ao vivo assim que "Este mês" ou o Side Panel sincronizar).
const PILOT_MTD_META_FALLBACK: Record<string, AccountMtdMetaSnapshot> = {
  '7836217066507712': {
    account_id: '7836217066507712',
    month_key: '2026-12',
    spend: 11032.36,
    conversion_spend: 5847.15,
    profile_traffic_spend: 5185.21,
    leads: 627,
    cpl: 9.33,
    followers_gained: 163,
    cps: 29.99,
    avg_daily_spend_7d: 718.53,
    updated_at: '2026-12-18T09:15:00-03:00'
  }
};

function readMtdMetaCache(): Record<string, AccountMtdMetaSnapshot> {
  try {
    const raw = localStorage.getItem(MTD_META_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveAccountMtdMetaSnapshot(snapshot: AccountMtdMetaSnapshot): void {
  const normId = normalizeAccountId(snapshot.account_id);
  if (!normId || !snapshot.month_key) return;
  try {
    const cache = readMtdMetaCache();
    cache[`${normId}::${snapshot.month_key}`] = {
      ...snapshot,
      account_id: normId
    };
    localStorage.setItem(MTD_META_CACHE_KEY, JSON.stringify(cache));
  } catch {}
}

export function getAccountMtdMetaSnapshot(
  accountId: string,
  monthKey?: string
): AccountMtdMetaSnapshot | null {
  const normId = normalizeAccountId(accountId);
  if (!normId) return null;
  const targetMonth = monthKey || getCurrentBrtMonthInfo().monthKey;
  const cache = readMtdMetaCache();
  const cached = cache[`${normId}::${targetMonth}`];
  if (cached) return cached;
  const pilot = PILOT_MTD_META_FALLBACK[normId];
  if (pilot && pilot.month_key === targetMonth) return pilot;
  return null;
}

/**
 * Retorna o snapshot mensal (Este mês / MTD) do Goals para a conta, se monitorada.
 * Prioriza o snapshot vindo do Supabase (`account_settings.investment_health`) quando
 * for mais recente que a base local; projetos somente-tráfego retornam null.
 */
export function getGoalsInvestmentSnapshot(
  accountId: string,
  cloudSnapshot?: GoalsInvestmentSnapshot | null
): GoalsInvestmentSnapshot | null {
  const normId = normalizeAccountId(accountId);
  if (!normId) return null;

  const bundled = BUNDLED_GOALS_INVESTMENT_SNAPSHOTS[normId] || null;

  if (cloudSnapshot && cloudSnapshot.month_key) {
    if (!bundled) return cloudSnapshot;
    const cloudTs = Date.parse(cloudSnapshot.synced_at || '') || 0;
    const bundledTs = Date.parse(bundled.synced_at || '') || 0;
    return cloudTs >= bundledTs ? cloudSnapshot : bundled;
  }

  return bundled;
}

export function isFullCurrentMonthRange(since: string, until: string): boolean {
  const info = getCurrentBrtMonthInfo();
  return since === info.monthStartIso && (until === info.todayIso || until >= info.todayIso);
}

function classifyRoasLevel(roas: number): { level: InvestmentHealthLevel; label: string } {
  if (roas >= ROAS_MIN_GREAT) return { level: 'OTIMO', label: 'Ótimo' };
  if (roas >= ROAS_MIN_HEALTHY) return { level: 'SAUDAVEL', label: 'Saudável' };
  if (roas >= ROAS_MIN_ATTENTION) return { level: 'ATENCAO', label: 'Atenção' };
  return { level: 'CRITICO', label: 'Crítico' };
}

function buildBudgetTarget(
  targetRoas: number,
  label: string,
  projectedRevenue: number,
  investmentActual: number,
  investmentProjected: number,
  currentDailyPace: number,
  daysInMonth: number,
  daysRemaining: number
): BudgetAdjustmentTarget {
  const maxMonthlySpend = targetRoas > 0 ? projectedRevenue / targetRoas : 0;
  const monthlyReductionBrl = Math.max(0, investmentProjected - maxMonthlySpend);
  const monthlyReductionPct =
    investmentProjected > 0 ? (monthlyReductionBrl / investmentProjected) * 100 : 0;

  const remainingBudgetForMonth = Math.max(0, maxMonthlySpend - investmentActual);
  const recommendedDailyRemaining =
    daysRemaining > 0 ? remainingBudgetForMonth / daysRemaining : 0;
  const sustainableDailyBudget = daysInMonth > 0 ? maxMonthlySpend / daysInMonth : 0;

  const dailyReductionVsCurrent = Math.max(0, currentDailyPace - sustainableDailyBudget);
  const dailyReductionPctVsCurrent =
    currentDailyPace > 0 ? (dailyReductionVsCurrent / currentDailyPace) * 100 : 0;

  const revenueNeededAtCurrentSpend = investmentProjected * targetRoas;
  const extraRevenueNeeded = Math.max(0, revenueNeededAtCurrentSpend - projectedRevenue);

  // Só é realisticamente alcançável "este mês só com corte" se sobrar pelo menos R$ 80/dia útil de verba
  const achievableThisMonthByCutOnly = recommendedDailyRemaining >= 80;

  return {
    target_roas: targetRoas,
    label,
    max_monthly_spend: parseFloat(maxMonthlySpend.toFixed(2)),
    monthly_reduction_brl: parseFloat(monthlyReductionBrl.toFixed(2)),
    monthly_reduction_pct: parseFloat(monthlyReductionPct.toFixed(1)),
    remaining_budget_for_month: parseFloat(remainingBudgetForMonth.toFixed(2)),
    recommended_daily_remaining: parseFloat(recommendedDailyRemaining.toFixed(2)),
    sustainable_daily_budget: parseFloat(sustainableDailyBudget.toFixed(2)),
    daily_reduction_vs_current: parseFloat(dailyReductionVsCurrent.toFixed(2)),
    daily_reduction_pct_vs_current: parseFloat(dailyReductionPctVsCurrent.toFixed(1)),
    extra_revenue_needed_if_keep_spend: parseFloat(extraRevenueNeeded.toFixed(2)),
    achievable_this_month_by_cut_only: achievableThisMonthByCutOnly
  };
}

/**
 * Avalia os 3 critérios de Saúde do Investimento exclusivamente em janela "Este mês" (MTD):
 * 1. ROAS (métrica principal definidora: <7x Crítico, 7–9x Atenção, 9–12x Saudável, >=12x Ótimo)
 * 2. CPL Real vs. Meta (peso leve / diagnóstico de causa)
 * 3. GAP de Ritmo: % Meta Fat. Consultas vs % Meta Investimento (fator de atenção, sem peso no status)
 */
export function evaluateInvestmentHealth(params: {
  snapshot: GoalsInvestmentSnapshot;
  mtdMeta?: AccountMtdMetaSnapshot | null;
  mtdGoalsLeads?: number | null;
  metaCpl?: number | null;
  avgDailySpend7d?: number | null;
}): InvestmentHealthAssessment {
  const { snapshot, mtdMeta, mtdGoalsLeads, metaCpl, avgDailySpend7d } = params;
  const monthInfo = getCurrentBrtMonthInfo();

  const investmentActual =
    snapshot.investment_actual > 0
      ? snapshot.investment_actual
      : mtdMeta && mtdMeta.spend > 0
      ? mtdMeta.spend
      : 0;
  const investmentMeta = snapshot.investment_meta;

  const estimatedTotalRevenueMtd =
    snapshot.total_revenue !== null && snapshot.total_revenue !== undefined
      ? parseFloat(Number(snapshot.total_revenue).toFixed(2))
      : parseFloat((snapshot.roas_actual * investmentActual).toFixed(2));

  const roasActual =
    snapshot.investment_actual > 0
      ? snapshot.roas_actual
      : investmentActual > 0 && estimatedTotalRevenueMtd > 0
      ? parseFloat((estimatedTotalRevenueMtd / investmentActual).toFixed(2))
      : snapshot.roas_actual;
  const roasProjected =
    snapshot.investment_actual > 0
      ? snapshot.roas_projected || roasActual
      : roasActual;
  const roasClass = classifyRoasLevel(roasActual);

  const fallbackProjectionFactor = monthInfo.daysInMonth / Math.max(1, monthInfo.day);
  const investmentProjected =
    snapshot.investment_projected > 0
      ? snapshot.investment_projected
      : investmentActual > 0
      ? parseFloat((investmentActual * fallbackProjectionFactor).toFixed(2))
      : 0;

  const projectionFactor =
    investmentActual > 0 && investmentProjected > 0
      ? investmentProjected / investmentActual
      : fallbackProjectionFactor;
  const estimatedTotalRevenueProjected = parseFloat(
    (estimatedTotalRevenueMtd * projectionFactor).toFixed(2)
  );

  // Dias decorridos / restantes (alinhado com a projeção do Goals)
  const daysInMonth = monthInfo.daysInMonth;
  const daysElapsed = parseFloat(
    Math.min(daysInMonth, Math.max(1, daysInMonth / Math.max(1, projectionFactor))).toFixed(1)
  );
  const daysRemaining = Math.max(1, Math.round(daysInMonth - daysElapsed));

  // Breakdown MTD de Meta Ads (Conversão vs Perfil/Seguidores)
  const mtdSpend = mtdMeta && mtdMeta.spend > 0 ? mtdMeta.spend : investmentActual;
  const mtdConversionSpend = mtdMeta?.conversion_spend ?? 0;
  const mtdProfileSpend = mtdMeta?.profile_traffic_spend ?? 0;
  const mtdProfileSharePct =
    mtdSpend > 0 && mtdProfileSpend > 0
      ? parseFloat(((mtdProfileSpend / mtdSpend) * 100).toFixed(1))
      : 0;

  const effectiveMtdLeads =
    mtdGoalsLeads && mtdGoalsLeads > 0
      ? mtdGoalsLeads
      : snapshot.mtd_leads_goals && snapshot.mtd_leads_goals > 0
      ? snapshot.mtd_leads_goals
      : mtdMeta?.leads ?? 0;

  let mtdCpl: number | null = null;
  if (effectiveMtdLeads > 0 && mtdConversionSpend > 0) {
    mtdCpl = parseFloat((mtdConversionSpend / effectiveMtdLeads).toFixed(2));
  } else if (mtdMeta?.cpl != null && mtdMeta.cpl > 0) {
    mtdCpl = mtdMeta.cpl;
  } else if (effectiveMtdLeads > 0 && investmentActual > 0) {
    mtdCpl = parseFloat((investmentActual / effectiveMtdLeads).toFixed(2));
  }

  const effectiveMetaCpl = metaCpl && metaCpl > 0 ? metaCpl : null;
  const cplDeltaPct =
    effectiveMetaCpl && mtdCpl !== null
      ? parseFloat((((mtdCpl - effectiveMetaCpl) / effectiveMetaCpl) * 100).toFixed(1))
      : null;

  let cplStatus: 'DENTRO' | 'ACIMA' | 'ALTO' | 'SEM_META' = 'SEM_META';
  if (cplDeltaPct !== null) {
    if (cplDeltaPct <= 0) cplStatus = 'DENTRO';
    else if (cplDeltaPct <= 25) cplStatus = 'ACIMA';
    else cplStatus = 'ALTO';
  }

  const conversionOnlyRoas =
    mtdConversionSpend > 0 && estimatedTotalRevenueMtd > 0
      ? parseFloat((estimatedTotalRevenueMtd / mtdConversionSpend).toFixed(2))
      : null;

  // Diagnóstico cruzado objetivo (ROAS × CPL)
  let crossDiagnosisTitle = '';
  let crossDiagnosisDetail = '';

  if (roasClass.level === 'CRITICO' || roasClass.level === 'ATENCAO') {
    if (cplStatus === 'DENTRO') {
      crossDiagnosisTitle = 'CPL dentro da meta, mas ROAS abaixo do ideal';
      crossDiagnosisDetail =
        `A captação está eficiente (${cplDeltaPct !== null ? `${cplDeltaPct.toFixed(0)}% vs meta` : 'dentro da meta'}), ` +
        `porém o retorno sobre o investimento (${roasActual.toFixed(2).replace('.', ',')}x) segue abaixo do ideal (≥ 9x). ` +
        `Vale ajustar o ritmo de investimento e acompanhar a conversão comercial no Goals.`;
    } else if (cplStatus === 'ACIMA' || cplStatus === 'ALTO') {
      crossDiagnosisTitle = 'ROAS abaixo do ideal com CPL acima da meta';
      crossDiagnosisDetail =
        `O custo por lead está +${(cplDeltaPct ?? 0).toFixed(0)}% acima da meta e o ROAS em ` +
        `${roasActual.toFixed(2).replace('.', ',')}x. Priorizar redução de orçamento e otimização da captação para retomar a saúde do retorno.`;
    } else {
      crossDiagnosisTitle = 'ROAS abaixo do ideal no mês';
      crossDiagnosisDetail =
        `O retorno atual (${roasActual.toFixed(2).replace('.', ',')}x) pede ajuste de orçamento para aproximar a operação da faixa saudável (≥ 9x).`;
    }
  } else {
    if (cplStatus === 'ACIMA' || cplStatus === 'ALTO') {
      crossDiagnosisTitle = 'ROAS forte mesmo com CPL acima da meta';
      crossDiagnosisDetail =
        `Os leads estão mais caros (+${(cplDeltaPct ?? 0).toFixed(0)}%), mas o retorno no caixa segue forte ` +
        `(${roasActual.toFixed(2).replace('.', ',')}x). Evitar cortes bruscos para preservar o resultado.`;
    } else {
      crossDiagnosisTitle = 'Operação equilibrada entre aquisição e retorno';
      crossDiagnosisDetail =
        `ROAS em ${roasActual.toFixed(2).replace('.', ',')}x` +
        (cplStatus === 'DENTRO' ? ' com CPL dentro da meta.' : '.') +
        ` Cenário favorável para manter ritmo ou planejar escala gradual.`;
    }
  }

  // Critério 3: GAP de Ritmo (% Fat. Consultas vs % Investimento) — fator de atenção sem peso
  const invPctAchieved =
    investmentMeta > 0 ? parseFloat(((investmentActual / investmentMeta) * 100).toFixed(1)) : 0;
  const invPctProjected =
    investmentMeta > 0 ? parseFloat(((investmentProjected / investmentMeta) * 100).toFixed(1)) : 0;
  const consPctAchieved =
    snapshot.consultas_meta > 0
      ? parseFloat(((snapshot.consultas_revenue / snapshot.consultas_meta) * 100).toFixed(1))
      : 0;
  const consPctProjected =
    snapshot.consultas_meta > 0
      ? parseFloat(((snapshot.consultas_projected / snapshot.consultas_meta) * 100).toFixed(1))
      : 0;
  const consTotalSoldPct =
    snapshot.consultas_meta > 0
      ? parseFloat(((snapshot.consultas_total_sold / snapshot.consultas_meta) * 100).toFixed(1))
      : 0;

  const consultasWithCurrentReceivable = parseFloat(
    (snapshot.consultas_revenue + snapshot.consultas_receivable_current).toFixed(2)
  );
  const consultasWithCurrentReceivablePct =
    snapshot.consultas_meta > 0
      ? parseFloat(((consultasWithCurrentReceivable / snapshot.consultas_meta) * 100).toFixed(1))
      : 0;

  const hasConsultasRevenueMeta = snapshot.consultas_meta > 0;
  const gapPp = hasConsultasRevenueMeta
    ? parseFloat((consPctAchieved - invPctAchieved).toFixed(1))
    : 0;
  const expectedConsultasAtSpend = hasConsultasRevenueMeta
    ? parseFloat(((invPctAchieved / 100) * snapshot.consultas_meta).toFixed(2))
    : 0;
  const gapBrlVsPacing = hasConsultasRevenueMeta
    ? parseFloat((snapshot.consultas_revenue - expectedConsultasAtSpend).toFixed(2))
    : 0;
  const nominalGapBrl = parseFloat((investmentActual - snapshot.consultas_revenue).toFixed(2));
  const plannedMonthlyGapBrl = hasConsultasRevenueMeta
    ? parseFloat((investmentMeta - snapshot.consultas_meta).toFixed(2))
    : 0;

  let gapLevel: InvestmentGapLevel = 'NORMAL';
  let gapLabel = 'Ritmo equilibrado';
  if (!hasConsultasRevenueMeta) {
    gapLevel = 'SEM_META';
    gapLabel = 'Sem meta de fat. consultas';
  } else if (invPctAchieved < GAP_MIN_SPEND_PCT_CARENCIA) {
    gapLevel = 'CARENCIA';
    gapLabel = 'Início do mês (< 15% da verba)';
  } else if (gapPp < GAP_ALERT_PP) {
    gapLevel = 'ALERTA';
    gapLabel = `GAP aberto (${gapPp.toFixed(1).replace('.', ',')} p.p.)`;
  } else if (gapPp < GAP_ATTENTION_PP) {
    gapLevel = 'ATENCAO';
    gapLabel = `GAP iniciando (${gapPp.toFixed(1).replace('.', ',')} p.p.)`;
  }

  // Ritmo diário e cenários de ajuste de orçamento
  const monthlyAvgDailyPace = parseFloat((investmentActual / Math.max(1, daysElapsed)).toFixed(2));
  const currentDailyPace =
    avgDailySpend7d && avgDailySpend7d > 0
      ? parseFloat(avgDailySpend7d.toFixed(2))
      : mtdMeta?.avg_daily_spend_7d && mtdMeta.avg_daily_spend_7d > 0
      ? parseFloat(mtdMeta.avg_daily_spend_7d.toFixed(2))
      : monthlyAvgDailyPace;

  const profileDailySpend = parseFloat((mtdProfileSpend / Math.max(1, daysElapsed)).toFixed(2));
  const conversionDailySpend = parseFloat(
    (mtdConversionSpend / Math.max(1, daysElapsed)).toFixed(2)
  );

  const target7x = buildBudgetTarget(
    ROAS_MIN_ATTENTION,
    'Sair do Crítico (ROAS 7x)',
    estimatedTotalRevenueProjected,
    investmentActual,
    investmentProjected,
    currentDailyPace,
    daysInMonth,
    daysRemaining
  );

  const target9x = buildBudgetTarget(
    ROAS_MIN_HEALTHY,
    'Zona Saudável (ROAS 9x)',
    estimatedTotalRevenueProjected,
    investmentActual,
    investmentProjected,
    currentDailyPace,
    daysInMonth,
    daysRemaining
  );

  const target12x = buildBudgetTarget(
    ROAS_MIN_GREAT,
    'Zona Ótima (ROAS 12x)',
    estimatedTotalRevenueProjected,
    investmentActual,
    investmentProjected,
    currentDailyPace,
    daysInMonth,
    daysRemaining
  );

  const budgetCapOverrunBrl =
    investmentMeta > 0 ? Math.max(0, parseFloat((investmentProjected - investmentMeta).toFixed(2))) : 0;
  const budgetCapDailyRemaining =
    investmentMeta > 0 && daysRemaining > 0
      ? parseFloat((Math.max(0, investmentMeta - investmentActual) / daysRemaining).toFixed(2))
      : 0;

  const scaleHeadroomMonthlyAt9x = Math.max(
    0,
    parseFloat((target9x.max_monthly_spend - investmentProjected).toFixed(2))
  );
  const scaleHeadroomDailyAt9x =
    daysRemaining > 0 ? parseFloat((scaleHeadroomMonthlyAt9x / daysRemaining).toFixed(2)) : 0;

  // Plano prático focado exclusivamente em ajuste de orçamento para o ROAS estimado + GAP
  const actionSteps: InvestmentHealthAssessment['action_steps'] = [];

  if (roasClass.level === 'CRITICO' || roasClass.level === 'ATENCAO') {
    if (roasClass.level === 'CRITICO') {
      if (target7x.achievable_this_month_by_cut_only) {
        actionSteps.push({
          priority: 1,
          title: `Reduzir orçamento diário para buscar ROAS 7x até o fim do mês`,
          detail:
            `No ritmo atual de faturamento, o teto restante para fechar ${snapshot.month_label} em 7x é ~R$ ${Math.round(target7x.recommended_daily_remaining)}/dia ` +
            `(economia de ~R$ ${Math.round(target7x.monthly_reduction_brl).toLocaleString('pt-BR')} frente à projeção atual). ` +
            `Como novo ritmo sustentável de mês cheio para 7x, a referência é ~R$ ${Math.round(target7x.sustainable_daily_budget)}/dia.`,
          impact_tag: `Teto 7x: R$ ${Math.round(target7x.recommended_daily_remaining)}/dia`,
          tone: 'critical'
        });
      } else {
        actionSteps.push({
          priority: 1,
          title: 'Recalibrar ritmo diário mirando o patamar sustentável de ROAS 7x',
          detail:
            `Como boa parte da verba do mês já foi utilizada, reduza gradualmente o orçamento diário em direção ao ritmo sustentável de ` +
            `~R$ ${Math.round(target7x.sustainable_daily_budget)}/dia para estabilizar o retorno em 7x.`,
          impact_tag: `Ritmo 7x: R$ ${Math.round(target7x.sustainable_daily_budget)}/dia`,
          tone: 'critical'
        });
      }

      actionSteps.push({
        priority: 2,
        title: 'Referência de orçamento para retornar à zona Saudável (ROAS 9x)',
        detail:
          `Para operar em 9x mantendo o faturamento projetado atual, o ritmo sustentável é ~R$ ${Math.round(target9x.sustainable_daily_budget)}/dia ` +
          `(-${target9x.daily_reduction_pct_vs_current.toFixed(0)}% frente ao ritmo atual). ` +
          `Caso mantenha a projeção de verba atual, seria necessário +R$ ${Math.round(target9x.extra_revenue_needed_if_keep_spend).toLocaleString('pt-BR')} em faturamento.`,
        impact_tag: `Ritmo 9x: R$ ${Math.round(target9x.sustainable_daily_budget)}/dia`,
        tone: 'warning'
      });
    } else {
      actionSteps.push({
        priority: 1,
        title: 'Ajuste moderado de orçamento para subir de Atenção (7x) para Saudável (9x)',
        detail:
          `Uma redução de ~${target9x.daily_reduction_pct_vs_current.toFixed(0)}% no ritmo diário ` +
          `(para ~R$ ${Math.round(target9x.sustainable_daily_budget)}/dia) posiciona a operação na zona saudável de 9x.`,
        impact_tag: `Ritmo 9x: R$ ${Math.round(target9x.sustainable_daily_budget)}/dia`,
        tone: 'warning'
      });
    }

    if (gapLevel === 'ATENCAO' || gapLevel === 'ALERTA') {
      const receivableCoversGap =
        consultasWithCurrentReceivablePct >= invPctAchieved &&
        snapshot.consultas_receivable_current > 0;
      actionSteps.push({
        priority: actionSteps.length + 1,
        title: receivableCoversGap
          ? 'Acompanhar compensação do "A Receber" de consultas'
          : 'Monitorar GAP entre verba investida e faturamento de consultas',
        detail: receivableCoversGap
          ? `O caixa recebido está ${Math.abs(gapPp).toFixed(1).replace('.', ',')} p.p. atrás da verba, mas há R$ ${snapshot.consultas_receivable_current.toLocaleString('pt-BR', { minimumFractionDigits: 2 })} a receber neste período (elevando para ${consultasWithCurrentReceivablePct.toFixed(1).replace('.', ',')}% da meta).`
          : `Consultas estão ${Math.abs(gapPp).toFixed(1).replace('.', ',')} p.p. atrás da verba (atraso de ~R$ ${Math.abs(gapBrlVsPacing).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}). Evite aumentar verba até o ritmo de consultas reagir.`,
        impact_tag: `GAP ${gapPp.toFixed(1).replace('.', ',')} p.p.`,
        tone: 'neutral'
      });
    }
  } else {
    actionSteps.push({
      priority: 1,
      title:
        roasClass.level === 'OTIMO'
          ? 'Operação em ROAS Ótimo — espaço real para escala controlada'
          : 'Operação Saudável — manter ritmo e otimização contínua',
      detail:
        scaleHeadroomMonthlyAt9x > 300
          ? `Com o retorno atual (${roasActual.toFixed(2).replace('.', ',')}x), há folga estimada de até +R$ ${Math.round(scaleHeadroomMonthlyAt9x).toLocaleString('pt-BR')}/mês ` +
            `(+R$ ${Math.round(scaleHeadroomDailyAt9x)}/dia nos dias restantes) mantendo o ROAS acima de 9x.`
          : `Orçamento bem calibrado com o retorno atual (${roasActual.toFixed(2).replace('.', ',')}x). Manter criativos vencedores e acompanhar o ritmo de consultas.`,
      impact_tag:
        scaleHeadroomDailyAt9x > 20 ? `Margem +R$ ${Math.round(scaleHeadroomDailyAt9x)}/dia` : 'No alvo',
      tone: 'positive'
    });
  }

  const effectiveSnapshot = {
    ...snapshot,
    investment_actual: investmentActual,
    investment_projected: investmentProjected
  };

  return {
    snapshot: effectiveSnapshot,
    level: roasClass.level,
    level_label: roasClass.label,
    roas_actual: roasActual,
    roas_projected: roasProjected,
    estimated_total_revenue_mtd: estimatedTotalRevenueMtd,
    estimated_total_revenue_projected: estimatedTotalRevenueProjected,
    conversion_only_roas: conversionOnlyRoas,
    mtd_spend: parseFloat(mtdSpend.toFixed(2)),
    mtd_conversion_spend: parseFloat(mtdConversionSpend.toFixed(2)),
    mtd_profile_spend: parseFloat(mtdProfileSpend.toFixed(2)),
    mtd_profile_share_pct: mtdProfileSharePct,
    mtd_leads: effectiveMtdLeads,
    mtd_cpl: mtdCpl,
    meta_cpl: effectiveMetaCpl,
    cpl_delta_pct: cplDeltaPct,
    cpl_status: cplStatus,
    mtd_followers: mtdMeta?.followers_gained ?? 0,
    mtd_cps: mtdMeta?.cps ?? null,
    cross_diagnosis_title: crossDiagnosisTitle,
    cross_diagnosis_detail: crossDiagnosisDetail,
    investment_pct_achieved: invPctAchieved,
    investment_pct_projected: invPctProjected,
    consultas_pct_achieved: consPctAchieved,
    consultas_pct_projected: consPctProjected,
    consultas_total_sold_pct: consTotalSoldPct,
    consultas_with_current_receivable: consultasWithCurrentReceivable,
    consultas_with_current_receivable_pct: consultasWithCurrentReceivablePct,
    gap_pp: gapPp,
    gap_level: gapLevel,
    gap_label: gapLabel,
    expected_consultas_at_spend: expectedConsultasAtSpend,
    gap_brl_vs_pacing: gapBrlVsPacing,
    nominal_gap_brl: nominalGapBrl,
    planned_monthly_gap_brl: plannedMonthlyGapBrl,
    days_in_month: daysInMonth,
    days_elapsed: daysElapsed,
    days_remaining: daysRemaining,
    current_daily_pace: currentDailyPace,
    monthly_avg_daily_pace: monthlyAvgDailyPace,
    profile_daily_spend: profileDailySpend,
    conversion_daily_spend: conversionDailySpend,
    target_7x: target7x,
    target_9x: target9x,
    target_12x: target12x,
    budget_cap_overrun_brl: budgetCapOverrunBrl,
    budget_cap_daily_remaining: budgetCapDailyRemaining,
    scale_headroom_monthly_at_9x: scaleHeadroomMonthlyAt9x,
    scale_headroom_daily_at_9x: scaleHeadroomDailyAt9x,
    action_steps: actionSteps
  };
}

/**
 * Calcula dinamicamente os números e o Plano de Ação (Tráfego + Comercial + Caixa)
 * para qualquer simulação (-20%, -30%, Buscar ROAS 7x, Buscar ROAS 9x, Buscar ROAS 12x, Meta de Verba ou slider livre).
 */
export function buildSimulationActionPlan(
  assessment: InvestmentHealthAssessment,
  presetId: SimulationPresetId,
  customCutPct?: number,
  monthlyConsultasFallback?: number | null
): SimulationActionPlan {
  const { snapshot } = assessment;
  const daysRem = Math.max(1, assessment.days_remaining);
  const daysElapsed = Math.max(1, assessment.days_elapsed);

  const baseDailySpend = Math.max(
    assessment.current_daily_pace,
    daysRem > 0 ? (snapshot.investment_projected - snapshot.investment_actual) / daysRem : 0
  );

  // Calcula % de corte ideal de cada preset
  const seek7xCutPct = assessment.target_7x.achievable_this_month_by_cut_only
    ? Math.min(
        75,
        Math.max(
          5,
          Math.round(
            (1 - assessment.target_7x.recommended_daily_remaining / Math.max(1, baseDailySpend)) *
              100
          )
        )
      )
    : Math.min(75, Math.max(10, Math.round(assessment.target_7x.daily_reduction_pct_vs_current)));

  const seek9xCutPct = assessment.target_9x.achievable_this_month_by_cut_only
    ? Math.min(
        75,
        Math.max(
          5,
          Math.round(
            (1 - assessment.target_9x.recommended_daily_remaining / Math.max(1, baseDailySpend)) *
              100
          )
        )
      )
    : Math.min(75, Math.max(15, Math.round(assessment.target_9x.daily_reduction_pct_vs_current)));

  const seek12xCutPct = assessment.target_12x.achievable_this_month_by_cut_only
    ? Math.min(
        75,
        Math.max(
          5,
          Math.round(
            (1 - assessment.target_12x.recommended_daily_remaining / Math.max(1, baseDailySpend)) *
              100
          )
        )
      )
    : Math.min(75, Math.max(5, Math.round(assessment.target_12x.daily_reduction_pct_vs_current)));

  const fitBudgetCutPct =
    assessment.budget_cap_overrun_brl > 0
      ? Math.min(
          75,
          Math.max(
            5,
            Math.round(
              (1 - assessment.budget_cap_daily_remaining / Math.max(1, baseDailySpend)) * 100
            )
          )
        )
      : 0;

  const defaultTargetRoasForGeneric =
    assessment.level === 'CRITICO'
      ? ROAS_MIN_ATTENTION
      : assessment.level === 'ATENCAO'
      ? ROAS_MIN_HEALTHY
      : ROAS_MIN_GREAT;

  let cutPct = 20;
  let targetRoas = defaultTargetRoasForGeneric;
  let label = 'Redução de -20%';

  if (presetId === 'cut_20') {
    cutPct = 20;
    targetRoas = defaultTargetRoasForGeneric;
    label = 'Redução de -20%';
  } else if (presetId === 'cut_30') {
    cutPct = 30;
    targetRoas = defaultTargetRoasForGeneric;
    label = 'Redução de -30%';
  } else if (presetId === 'seek_7x') {
    cutPct = seek7xCutPct;
    targetRoas = ROAS_MIN_ATTENTION;
    label = 'Buscar ROAS 7x';
  } else if (presetId === 'seek_9x') {
    cutPct = seek9xCutPct;
    targetRoas = ROAS_MIN_HEALTHY;
    label = 'Buscar ROAS 9x';
  } else if (presetId === 'seek_12x') {
    cutPct = seek12xCutPct;
    targetRoas = ROAS_MIN_GREAT;
    label = 'Buscar ROAS 12x';
  } else if (presetId === 'fit_budget') {
    cutPct = fitBudgetCutPct;
    targetRoas =
      assessment.level === 'SAUDAVEL' || assessment.level === 'OTIMO'
        ? ROAS_MIN_GREAT
        : ROAS_MIN_HEALTHY;
    label = 'Ajustar à Meta de Verba';
  } else {
    cutPct = Math.min(75, Math.max(0, Math.round(customCutPct ?? 20)));
    targetRoas = defaultTargetRoasForGeneric;
    label = `Simulação -${cutPct}%`;
  }

  const newDailySpend = parseFloat(Math.max(0, baseDailySpend * (1 - cutPct / 100)).toFixed(2));
  const dailySavings = parseFloat(Math.max(0, baseDailySpend - newDailySpend).toFixed(2));
  const monthlySavings = parseFloat((dailySavings * daysRem).toFixed(2));
  const projectedMonthlySpend = parseFloat(
    (snapshot.investment_actual + newDailySpend * daysRem).toFixed(2)
  );
  const projectedRoasThisMonth =
    projectedMonthlySpend > 0
      ? parseFloat((assessment.estimated_total_revenue_projected / projectedMonthlySpend).toFixed(2))
      : 0;
  const fullMonthSpend = newDailySpend * assessment.days_in_month;
  const projectedRoasFullMonth =
    fullMonthSpend > 0
      ? parseFloat((assessment.estimated_total_revenue_projected / fullMonthSpend).toFixed(2))
      : 0;

  // ============================================================================
  // MÉTRICAS COMERCIAIS (Consultas/dia e Procedimentos derivados do Goals)
  // ============================================================================
  const consultasFromCac =
    snapshot.consultas_qty_actual && snapshot.consultas_qty_actual > 0
      ? snapshot.consultas_qty_actual
      : snapshot.cac_consulta_real && snapshot.cac_consulta_real > 0
      ? Math.round(snapshot.investment_actual / snapshot.cac_consulta_real)
      : 0;
  const consultasMetaQty =
    snapshot.consultas_qty_meta && snapshot.consultas_qty_meta > 0
      ? snapshot.consultas_qty_meta
      : snapshot.cac_consulta_okr && snapshot.cac_consulta_okr > 0
      ? Math.round(snapshot.investment_meta / snapshot.cac_consulta_okr)
      : 0;
  const avgConsultaTicket =
    consultasMetaQty > 0 && snapshot.consultas_meta > 0
      ? parseFloat((snapshot.consultas_meta / consultasMetaQty).toFixed(2))
      : consultasFromCac > 0 && snapshot.consultas_revenue > 0
      ? parseFloat((snapshot.consultas_revenue / consultasFromCac).toFixed(2))
      : 500;

  const consultasSoldMtd =
    consultasFromCac > 0
      ? consultasFromCac
      : monthlyConsultasFallback && monthlyConsultasFallback > 0
      ? monthlyConsultasFallback
      : snapshot.consultas_revenue > 0
      ? Math.max(1, Math.round(snapshot.consultas_revenue / avgConsultaTicket))
      : 0;

  const procedimentosSoldMtd =
    snapshot.procedimentos_qty_actual && snapshot.procedimentos_qty_actual > 0
      ? snapshot.procedimentos_qty_actual
      : snapshot.cac_procedimento_real && snapshot.cac_procedimento_real > 0
      ? Math.round(snapshot.investment_actual / snapshot.cac_procedimento_real)
      : 0;

  const currentConsultasPerDay = parseFloat((consultasSoldMtd / daysElapsed).toFixed(2));

  // Retorno total médio por consulta (somando consulta + procedimentos fechados pela operação;
  // quando o mês ainda tem R$ 0 de retorno, estima pelo LTV-alvo do OKR para não distorcer a meta comercial)
  const okrEstimatedRevPerConsulta =
    consultasMetaQty > 0 && snapshot.investment_meta > 0
      ? parseFloat(
          Math.max(
            avgConsultaTicket,
            (snapshot.investment_meta * ROAS_MIN_HEALTHY) / consultasMetaQty
          ).toFixed(2)
        )
      : avgConsultaTicket;

  const avgTotalRevenuePerConsulta =
    consultasSoldMtd > 0 && assessment.estimated_total_revenue_mtd > 0
      ? parseFloat((assessment.estimated_total_revenue_mtd / consultasSoldMtd).toFixed(2))
      : okrEstimatedRevPerConsulta;

  // Consultas/dia necessárias para fechar a META de Fat. Consultas do mês
  const consultasRevenueRemaining = Math.max(0, snapshot.consultas_meta - snapshot.consultas_revenue);
  const consultasRemainingForMeta =
    avgConsultaTicket > 0 ? consultasRevenueRemaining / avgConsultaTicket : 0;
  const consultasPerDayForMeta = parseFloat((consultasRemainingForMeta / daysRem).toFixed(2));

  const consultasRevenueRemWithReceivable = Math.max(
    0,
    snapshot.consultas_meta - assessment.consultas_with_current_receivable
  );
  const consultasPerDayForMetaWithReceivable = parseFloat(
    ((consultasRevenueRemWithReceivable / Math.max(1, avgConsultaTicket)) / daysRem).toFixed(2)
  );

  // Faturamento e consultas/dia necessárias nos próximos dias para ATINGIR o ROAS alvo com esta simulação
  const requiredTotalRevenueForTargetRoas = projectedMonthlySpend * targetRoas;
  const revenueRemainingNeeded = Math.max(
    0,
    requiredTotalRevenueForTargetRoas - assessment.estimated_total_revenue_mtd
  );
  const extraRevenueVsCurrentProjection = Math.max(
    0,
    requiredTotalRevenueForTargetRoas - assessment.estimated_total_revenue_projected
  );
  const consultasRemainingForTargetRoas =
    avgTotalRevenuePerConsulta > 0
      ? Math.ceil(revenueRemainingNeeded / avgTotalRevenuePerConsulta)
      : 0;
  const consultasPerDayForTargetRoas = parseFloat(
    (consultasRemainingForTargetRoas / daysRem).toFixed(2)
  );

  // ============================================================================
  // PLANO DE AÇÃO DINÂMICO (TRÁFEGO + COMERCIAL + CAIXA)
  // ============================================================================
  const steps: SimulationPlanStep[] = [];
  const fmtBrl = (v: number) =>
    v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const fmtDec = (v: number) => v.toFixed(1).replace('.', ',');
  const fmtRoasLocal = (v: number) => `${v.toFixed(2).replace('.', ',')}x`;

  // Passo 1: Tráfego (ajuste exato desta simulação)
  const reachesTargetThisMonth = projectedRoasThisMonth >= targetRoas - 0.05;
  const reachesTargetNextMonth = projectedRoasFullMonth >= targetRoas - 0.05;

  steps.push({
    priority: 1,
    area: 'TRAFEGO',
    title:
      cutPct > 0
        ? `Ajustar verba diária para ${fmtBrl(newDailySpend)}/dia (-${cutPct}%)`
        : `Manter ritmo atual de ${fmtBrl(newDailySpend)}/dia`,
    detail:
      cutPct > 0
        ? `Redução de ${fmtBrl(dailySavings)}/dia nos próximos ${daysRem} dias (economia de ${fmtBrl(monthlySavings)} até fechar ${snapshot.month_label}, projetando ${fmtBrl(projectedMonthlySpend)} no mês). ` +
          (reachesTargetThisMonth
            ? `Somente esse ajuste já projeta o ROAS do mês para ${fmtRoasLocal(projectedRoasThisMonth)} (meta ${targetRoas}x atingida).`
            : reachesTargetNextMonth
            ? `Neste mês o ROAS sobe para ${fmtRoasLocal(projectedRoasThisMonth)} e no próximo ciclo completo já estabiliza em ${fmtRoasLocal(projectedRoasFullMonth)}.`
            : `Mantendo o ritmo atual de vendas, o ROAS do mês sobe de ${fmtRoasLocal(assessment.roas_actual)} para ${fmtRoasLocal(projectedRoasThisMonth)} — precisando combinar com aceleração comercial abaixo.`)
        : `Sem redução de verba, o retorno depende 100% da aceleração de fechamentos no comercial para sair de ${fmtRoasLocal(assessment.roas_actual)}.`,
    metric_badge: cutPct > 0 ? `-${fmtBrl(dailySavings)}/dia` : 'Sem corte',
    tone: reachesTargetThisMonth ? 'positive' : cutPct >= 25 ? 'warning' : 'critical'
  });

  // Passo 2: Comercial — Consultas/dia necessárias para atingir o ROAS alvo desta simulação
  const needsAcceleration = consultasPerDayForTargetRoas > currentConsultasPerDay + 0.05;
  const procRatio =
    consultasSoldMtd > 0 && procedimentosSoldMtd > 0
      ? procedimentosSoldMtd / consultasSoldMtd
      : 0;
  const estProcNeeded =
    procRatio > 0 ? Math.max(1, Math.round(consultasRemainingForTargetRoas * procRatio)) : 0;

  steps.push({
    priority: 2,
    area: 'COMERCIAL',
    title: `Comercial: vender ~${fmtDec(consultasPerDayForTargetRoas)} consulta(s)/dia para fechar em ${targetRoas}x`,
    detail:
      `Ritmo atual do comercial: ${fmtDec(currentConsultasPerDay)}/dia (${consultasSoldMtd} consultas` +
      (procedimentosSoldMtd > 0 ? ` e ${procedimentosSoldMtd} procedimentos` : '') +
      ` até agora, gerando média de ${fmtBrl(avgTotalRevenuePerConsulta)} por consulta). ` +
      `Com a verba de ${fmtBrl(projectedMonthlySpend)}, bater ROAS ${targetRoas}x exige ~${consultasRemainingForTargetRoas} consultas` +
      (estProcNeeded > 0 ? ` (~${estProcNeeded} procedimentos no funil)` : '') +
      ` nos próximos ${daysRem} dias` +
      (extraRevenueVsCurrentProjection > 500
        ? ` (+${fmtBrl(extraRevenueVsCurrentProjection)} acima da projeção atual).`
        : ` — ritmo já compatível com o histórico atual da operação!`),
    metric_badge: `${fmtDec(consultasPerDayForTargetRoas)} cons./dia`,
    tone: needsAcceleration ? 'warning' : 'positive'
  });

  // Passo 3: Comercial & Caixa — Meta de Fat. Consultas + A Receber + CPL
  if (consultasRevenueRemaining > 0) {
    const hasReceivable = snapshot.consultas_receivable_current > 0;
    steps.push({
      priority: 3,
      area: 'CAIXA',
      title: `Meta de Consultas: ${fmtDec(consultasPerDayForMeta)}/dia para bater ${fmtBrl(snapshot.consultas_meta)}`,
      detail:
        `Faltam ${fmtBrl(consultasRevenueRemaining)} em consultas recebidas (~${Math.ceil(consultasRemainingForMeta)} consultas ao ticket de ${fmtBrl(avgConsultaTicket)}). ` +
        (hasReceivable
          ? `Confirmando os ${fmtBrl(snapshot.consultas_receivable_current)} já em "A Receber", a meta cai para ${fmtDec(consultasPerDayForMetaWithReceivable)} consulta(s)/dia` +
            (assessment.cpl_status === 'DENTRO'
              ? ` — como o CPL está ótimo (${assessment.cpl_delta_pct?.toFixed(0)}%), o foco do time deve ser agendamento, comparecimento e cobrança.`
              : '.')
          : assessment.cpl_status === 'DENTRO'
          ? `Com CPL dentro da meta (${assessment.cpl_delta_pct?.toFixed(0)}%), o volume de leads já sustenta essa meta se o comercial melhorar comparecimento e fechamento.`
          : `Alinhar meta diária de agendamentos com o comercial para fechar o GAP de ${assessment.gap_pp.toFixed(1).replace('.', ',')} p.p.`),
      metric_badge: hasReceivable
        ? `${fmtDec(consultasPerDayForMetaWithReceivable)}/dia c/ A Receber`
        : `${fmtDec(consultasPerDayForMeta)}/dia`,
      tone: assessment.gap_level === 'ALERTA' ? 'warning' : 'neutral'
    });
  }

  return {
    preset_id: presetId,
    label,
    cut_pct: cutPct,
    target_roas: targetRoas,
    base_daily_spend: parseFloat(baseDailySpend.toFixed(2)),
    new_daily_spend: newDailySpend,
    daily_savings: dailySavings,
    monthly_savings: monthlySavings,
    projected_monthly_spend: projectedMonthlySpend,
    projected_roas_this_month: projectedRoasThisMonth,
    projected_roas_full_month: projectedRoasFullMonth,
    consultas_sold_mtd: consultasSoldMtd,
    current_consultas_per_day: currentConsultasPerDay,
    procedimentos_sold_mtd: procedimentosSoldMtd,
    avg_consulta_ticket: avgConsultaTicket,
    avg_total_revenue_per_consulta: avgTotalRevenuePerConsulta,
    consultas_per_day_for_consultas_meta: consultasPerDayForMeta,
    consultas_per_day_for_consultas_meta_with_receivable: consultasPerDayForMetaWithReceivable,
    consultas_remaining_for_target_roas: consultasRemainingForTargetRoas,
    consultas_per_day_for_target_roas: consultasPerDayForTargetRoas,
    extra_revenue_needed_for_target_roas: parseFloat(extraRevenueVsCurrentProjection.toFixed(2)),
    steps
  };
}
