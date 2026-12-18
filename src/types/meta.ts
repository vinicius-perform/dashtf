export interface MetaFundingSourceDetails {
  id?: string;
  display_string?: string;
  type?: number;
}

export type DetectedPaymentMethod = 'PREPAY' | 'POSTPAY' | 'UNKNOWN';
export type PaymentModeOverride = 'auto' | 'prepay' | 'postpay';
export type HealthLevel = 'CRITICO' | 'ATENCAO' | 'SAUDAVEL';
export type InvestmentHealthLevel = 'CRITICO' | 'ATENCAO' | 'SAUDAVEL' | 'OTIMO';
export type InvestmentGapLevel = 'CARENCIA' | 'NORMAL' | 'ATENCAO' | 'ALERTA' | 'SEM_META';

export interface GoalsInvestmentSnapshot {
  account_id: string;
  project_name: string;
  month_key: string; // YYYY-MM (sempre mês atual / MTD)
  month_label: string; // ex.: "Dez/2026"
  investment_actual: number; // Investimento no mês (Goals)
  investment_meta: number; // Meta mensal de investimento
  investment_projected: number; // Projeção mensal de investimento
  investment_expected_to_date: number; // "Deveria ter investido"
  consultas_revenue: number; // Fat. Consultas recebido no mês
  consultas_meta: number; // Meta mensal de Fat. Consultas
  consultas_projected: number; // Projeção mensal de Fat. Consultas
  consultas_receivable_current: number; // A Receber neste período
  consultas_receivable_next: number; // A receber (próx. período)
  consultas_total_sold: number; // Total Vendido (recebido + a receber)
  total_revenue?: number | null; // Faturamento Total (Consultas + Procedimentos)
  roas_actual: number; // ROAS Atual (Goals)
  roas_projected: number; // ROAS Projetado (Goals)
  cac_consulta_real?: number | null;
  cac_consulta_okr?: number | null;
  cac_procedimento_real?: number | null;
  cac_procedimento_okr?: number | null;
  consultas_qty_actual?: number | null;
  consultas_qty_meta?: number | null;
  procedimentos_qty_actual?: number | null;
  procedimentos_qty_meta?: number | null;
  mtd_leads_goals?: number | null;
  synced_at: string;
  is_pilot?: boolean;
}

export interface AccountMtdMetaSnapshot {
  account_id: string;
  month_key: string; // YYYY-MM
  spend: number;
  conversion_spend: number;
  profile_traffic_spend: number;
  leads: number;
  cpl: number | null;
  followers_gained: number;
  cps: number | null;
  avg_daily_spend_7d: number;
  updated_at: string;
}

export interface BudgetAdjustmentTarget {
  target_roas: number;
  label: string;
  max_monthly_spend: number;
  monthly_reduction_brl: number;
  monthly_reduction_pct: number;
  remaining_budget_for_month: number;
  recommended_daily_remaining: number;
  sustainable_daily_budget: number;
  daily_reduction_vs_current: number;
  daily_reduction_pct_vs_current: number;
  extra_revenue_needed_if_keep_spend: number;
  achievable_this_month_by_cut_only: boolean;
}

export type SimulationPresetId =
  | 'cut_20'
  | 'cut_30'
  | 'seek_7x'
  | 'seek_9x'
  | 'seek_12x'
  | 'fit_budget'
  | 'custom';

export interface SimulationPlanStep {
  priority: number;
  area: 'TRAFEGO' | 'COMERCIAL' | 'CAIXA';
  title: string;
  detail: string;
  metric_badge: string;
  tone: 'critical' | 'warning' | 'positive' | 'neutral';
}

export interface SimulationActionPlan {
  preset_id: SimulationPresetId;
  label: string;
  cut_pct: number;
  target_roas: number;
  base_daily_spend: number;
  new_daily_spend: number;
  daily_savings: number;
  monthly_savings: number;
  projected_monthly_spend: number;
  projected_roas_this_month: number;
  projected_roas_full_month: number;
  // Comercial (Consultas/dia e Faturamento)
  consultas_sold_mtd: number;
  current_consultas_per_day: number;
  procedimentos_sold_mtd: number;
  avg_consulta_ticket: number;
  avg_total_revenue_per_consulta: number;
  consultas_per_day_for_consultas_meta: number;
  consultas_per_day_for_consultas_meta_with_receivable: number;
  consultas_remaining_for_target_roas: number;
  consultas_per_day_for_target_roas: number;
  extra_revenue_needed_for_target_roas: number;
  steps: SimulationPlanStep[];
}

export interface InvestmentHealthAssessment {
  snapshot: GoalsInvestmentSnapshot;
  level: InvestmentHealthLevel;
  level_label: string;
  // Critério 1: ROAS (definidor)
  roas_actual: number;
  roas_projected: number;
  estimated_total_revenue_mtd: number;
  estimated_total_revenue_projected: number;
  conversion_only_roas: number | null;
  // Critério 2: CPL Real vs Meta (MTD, peso leve)
  mtd_spend: number;
  mtd_conversion_spend: number;
  mtd_profile_spend: number;
  mtd_profile_share_pct: number;
  mtd_leads: number;
  mtd_cpl: number | null;
  meta_cpl: number | null;
  cpl_delta_pct: number | null;
  cpl_status: 'DENTRO' | 'ACIMA' | 'ALTO' | 'SEM_META';
  mtd_followers: number;
  mtd_cps: number | null;
  cross_diagnosis_title: string;
  cross_diagnosis_detail: string;
  // Critério 3: GAP Investimento vs Fat. Consultas (fator de atenção, sem peso)
  investment_pct_achieved: number;
  investment_pct_projected: number;
  consultas_pct_achieved: number;
  consultas_pct_projected: number;
  consultas_total_sold_pct: number;
  consultas_with_current_receivable: number;
  consultas_with_current_receivable_pct: number;
  gap_pp: number; // (% Fat. Consultas) - (% Investimento)
  gap_level: InvestmentGapLevel;
  gap_label: string;
  expected_consultas_at_spend: number;
  gap_brl_vs_pacing: number;
  nominal_gap_brl: number;
  planned_monthly_gap_brl: number;
  // Orçamento & Sugestão de Redução / Escala
  days_in_month: number;
  days_elapsed: number;
  days_remaining: number;
  current_daily_pace: number; // Ritmo atual (7d ou média MTD)
  monthly_avg_daily_pace: number;
  profile_daily_spend: number;
  conversion_daily_spend: number;
  target_7x: BudgetAdjustmentTarget;
  target_9x: BudgetAdjustmentTarget;
  target_12x: BudgetAdjustmentTarget;
  budget_cap_overrun_brl: number; // > 0 quando projeção mensal ultrapassa a Meta de Investimento
  budget_cap_daily_remaining: number; // Quanto gastar/dia nos dias restantes para fechar exatamente na Meta de Verba
  scale_headroom_monthly_at_9x: number; // > 0 quando ROAS >= 9x
  scale_headroom_daily_at_9x: number;
  action_steps: Array<{
    priority: number;
    title: string;
    detail: string;
    impact_tag?: string;
    tone: 'critical' | 'warning' | 'positive' | 'neutral';
  }>;
}

export interface HealthAlertReason {
  code:
    | 'ACCOUNT_DISABLED'
    | 'PAYMENT_UNSETTLED'
    | 'ACCOUNT_INACTIVE'
    | 'SPEND_CAP_REACHED'
    | 'SPEND_CAP_LOW'
    | 'ZERO_SPEND_TODAY'
    | 'NO_ACTIVE_CAMPAIGNS'
    | 'PREPAY_CRITICAL'
    | 'PREPAY_LOW'
    | 'CPL_ABOVE_TARGET'
    | 'CPS_ABOVE_TARGET'
    | 'SYNC_ERROR';
  level: 'CRITICO' | 'ATENCAO';
  label: string;
  detail?: string;
}

export interface ClientHealthConfig {
  account_id: string;
  display_name?: string;
  bm_id?: string;
  bm_name?: string;
  manager_name?: string | null;
  goals_project_name?: string | null;
  goals_synced_at?: string | null;
  payment_mode: PaymentModeOverride;
  meta_cpl: number | null;
  meta_cps: number | null;
  alert_days_threshold: number;
  claude_project_url: string | null;
  last_sale_date?: string | null; // YYYY-MM-DD da última consulta/venda no Goals
  days_without_sale?: number | null; // Dias completos sem venda (null = projeto só tráfego / não monitorado no Goals)
  monthly_consultas?: number | null; // Total de consultas vendidas no mês atual no Goals
  sales_synced_at?: string | null; // Última vistoria de vendas (00:01 / 12:59)
  investment_health?: GoalsInvestmentSnapshot | null; // Snapshot MTD de Saúde do Investimento vindo do Goals
  updated_at?: string;
}

export interface GoalsAccountAssignment {
  account_id?: string;
  client_name: string;
  manager_name: string;
  bm_name?: string;
  ad_account_name?: string;
  meta_cpl?: number | null;
}

export interface GoalsSyncRun {
  id?: string;
  status: 'SUCCESS' | 'PARTIAL' | 'ERROR';
  source: 'goals_agent' | 'manual_import';
  total_projects: number;
  matched_accounts: number;
  unmatched_projects: string[];
  managers_summary: Record<string, number>;
  schedule_label: string;
  notes?: string | null;
  synced_at: string;
}

export interface BmConnection {
  id: string;
  bm_id: string;
  bm_name: string;
  access_token?: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface MetaAdAccount {
  id: string; // e.g. "1115861513053539" (normalized without act_)
  raw_id: string; // e.g. "act_1115861513053539"
  name: string;
  account_status: number;
  disable_reason?: number;
  currency: string;
  timezone_name: string;
  business_id?: string;
  business_name?: string;
  balance?: number | string;
  amount_spent?: number | string;
  spend_cap?: number | string;
  is_prepay_account?: boolean;
  is_hybrid_payment?: boolean;
  funding_source?: string;
  min_daily_budget?: number;
  funding_source_details?: MetaFundingSourceDetails;
  detected_payment_method?: DetectedPaymentMethod;
  payment_label?: string;
  meta_available_balance?: number | null;
  token_source_bm_id?: string;
}

export interface MetaAccountCarteiraItem {
  id: string;
  raw_id: string;
  name: string;
  account_status: number;
  disable_reason?: number;
  currency: string;
  timezone_name: string;
  business_id?: string;
  business_name?: string;
  manager_name?: string | null;
  is_prepay_account: boolean;
  is_hybrid_payment?: boolean; // Conta pós-paga (Cartão) que também possui fundos pré-pagos positivos
  funding_source?: string;
  funding_source_details?: MetaFundingSourceDetails;
  detected_payment_method?: DetectedPaymentMethod;
  payment_mode?: PaymentModeOverride;
  payment_label?: string;
  meta_available_balance?: number | null; // Saldo bruto informado em funding_source_details.display_string
  net_available_balance?: number | null; // Saldo líquido real disponível para anúncios (já descontado 12,15% de ISS + PIS/COFINS e eventual imposto pendente)
  estimated_tax_reserve?: number | null; // Parcela do saldo bruto que pertence a impostos da Meta (ISS 2,9% + PIS/COFINS 9,25%)
  pending_cycle_tax?: number | null; // Imposto pendente estimado sobre ciclo não liquidado (13,83% sobre spend pendente)
  gross_daily_burn_rate?: number | null; // Consumo diário bruto real incluindo impostos (mídia ÷ 0,8785)
  spend_cap_remaining?: number | null; // Limite restante (spend_cap - amount_spent) quando spend_cap > 0
  postpay_unpaid_balance?: number | null; // Fatura/saldo devedor em contas pós-pagas (Cartão)
  balance_source?: 'meta_display' | 'meta_spend_cap' | 'financeiro' | 'unavailable';
  balance: number; // Saldo em Reais
  amount_spent: number;
  spend_cap?: number;
  daily_budget: number; // R$/dia de campanhas ativas ou ritmo médio
  spend: number; // Gasto total da conta no período
  conversion_spend?: number; // Gasto apenas em campanhas de conversão (leads/mensagens/vendas)
  conversion_campaigns_count?: number; // Quantidade de campanhas de conversão com veiculação no período
  profile_traffic_spend?: number; // Gasto em campanhas de visita ao perfil / tráfego / alcance
  spend_today?: number; // Gasto especificamente hoje (para detectar conta parada)
  avg_daily_spend_7d?: number; // Ritmo médio diário real dos últimos 7 dias
  active_campaigns_count?: number; // Total de campanhas ativas na conta
  conversas: number; // Conversas por mensagem
  profile_visits: number; // Visitas ao perfil
  leads?: number; // Leads gerados
  followers_gained?: number; // Novos seguidores no período (campanhas de perfil/seguidores ou total da conta)
  followers_total_all?: number; // Total de seguidores em todas as campanhas da conta
  followers_from_profile_campaigns?: boolean; // true quando há campanha dedicada de perfil/seguidores
  cps?: number | null; // Custo por seguidor
  meta_cps?: number | null; // Meta de CPS (padrão base R$ 5,00)
  resultsType: 'leads' | 'conversas' | 'visitas' | 'nenhum';
  resultsCount: number;
  leads_source?: 'goals' | 'meta'; // 'goals' quando os leads vêm do Funil de Vendas por SDR do Goals
  meta_results_count?: number; // Quantidade original de conversões da Meta para referência
  goals_leads_daily?: Array<{ date: string; leads: number }>; // Leads dia a dia do Goals no período selecionado
  cpl: number | null; // Custo por resultado (CPL atual)
  meta_cpl: number | null; // Meta de CPL salva no Supabase
  remaining_days: number | null; // Saldo / Ritmo diário
  alert_days_threshold?: number; // Limiar configurável por cliente (default: 3 dias)
  status_meta_percent: number | null; // ((cpl - meta_cpl) / meta_cpl) * 100
  excesso_pago: number | null; // Excedente total pago além da meta
  total_abastecido_liquido?: number; // Total abastecido líquido pago (descontado imposto)
  total_abastecido_bruto?: number; // Total abastecido bruto pago
  imposto_abastecido?: number; // Total de imposto retido nas recargas pagas
  claude_project_url?: string | null; // Atalho 1-clique para o Projeto/Chat no Claude
  last_sale_date?: string | null; // YYYY-MM-DD da última consulta/venda no Goals
  days_without_sale?: number | null; // Dias sem venda (null = projeto sem comercial no Goals)
  monthly_consultas?: number | null; // Consultas no mês atual no Goals
  sales_synced_at?: string | null; // Timestamp da última vistoria de vendas no Goals
  health_level?: HealthLevel;
  health_score?: number;
  health_reasons?: HealthAlertReason[];
  investment_health?: InvestmentHealthAssessment | null;
  sync_error?: string | null;
}

export interface FilterTag {
  id: string;
  type: 'NAME' | 'ID' | 'STATUS' | 'SPEND';
  label: string;
  value: string;
}

export interface MetaBusinessManager {
  id: string;
  name: string;
}

export interface DataLineage {
  source: 'META_MARKETING_API';
  endpoint: string;
  apiVersion: string;
  fetchedAt: string;
  accountId: string;
  level: 'ACCOUNT' | 'CAMPAIGN' | 'ADSET' | 'AD';
  recordId: string;
  rawRecord: any;
  reconciliationStatus: 'VALID' | 'WARNING' | 'ERROR' | 'INCOMPLETE';
  derivedFormulas?: Record<string, string>;
}

export type DeliveryStatusType = 
  | 'ACTIVE' 
  | 'SCHEDULED' 
  | 'IN_LEARNING' 
  | 'LEARNING_LIMITED' 
  | 'PENDING_REVIEW' 
  | 'DISAPPROVED' 
  | 'ACCOUNT_ERROR' 
  | 'NOT_DELIVERING' 
  | 'PAUSED' 
  | 'COMPLETED';

export interface DeliveryStatusInfo {
  code: DeliveryStatusType;
  label: string; // e.g. "Ativo", "Programado", "Em aprendizado", "Aprendizado limitado", "Em análise", "Rejeitado", "Pausado", "Concluído"
  badgeColor: 'green' | 'blue' | 'yellow' | 'amber' | 'red' | 'gray';
  reason?: string; // Detailed tooltip message from Meta API
}

export interface MetaCampaign {
  id: string;
  name: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  effective_status?: string;
  deliveryInfo: DeliveryStatusInfo;
  objective: string;
  daily_budget?: number | null;
  lifetime_budget?: number | null;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  inline_link_clicks?: number | null;
  ctr: number | null;
  cpc: number | null;
  conversions: number | null;
  resultLabel: string | null;
  cpa: number | null;
  roas: number | null;
  reach: number | null;
  frequency: number | null;
  cpm: number | null;
  profileVisits: number | null;
  retentionPct: number | null;
  followersGained: number | null;
  cps: number | null;
  landingPageViews: number | null;
  actions?: any[];
  created_time: string;
  rawRecord?: any;
  lineage?: DataLineage;
}

export interface MetaAdSet {
  id: string;
  campaign_id: string;
  campaign_name: string;
  name: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  effective_status?: string;
  deliveryInfo: DeliveryStatusInfo;
  targeting_summary: string;
  daily_budget?: number | null;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  inline_link_clicks?: number | null;
  ctr: number | null;
  cpc: number | null;
  conversions: number | null;
  resultLabel: string | null;
  cpa: number | null;
  roas: number | null;
  reach: number | null;
  frequency: number | null;
  cpm: number | null;
  profileVisits: number | null;
  retentionPct: number | null;
  followersGained: number | null;
  cps: number | null;
  landingPageViews: number | null;
  actions?: any[];
  rawRecord?: any;
  lineage?: DataLineage;
}

export interface MetaAd {
  id: string;
  adset_id: string;
  adset_name: string;
  campaign_id: string;
  campaign_name: string;
  name: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  effective_status?: string;
  deliveryInfo: DeliveryStatusInfo;
  format: 'IMAGE' | 'VIDEO' | 'CAROUSEL';
  thumbnail_url: string;
  headline: string;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  inline_link_clicks?: number | null;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  reach: number | null;
  frequency: number | null;
  conversions: number | null;
  resultLabel: string | null;
  cpa: number | null;
  profileVisits: number | null;
  retentionPct: number | null;
  followersGained: number | null;
  cps: number | null;
  landingPageViews: number | null;
  actions?: any[];
  roas: number | null;
  rawRecord?: any;
  lineage?: DataLineage;
}

export interface GerenciadorSummary {
  investimentoTotal: number | null;
  cpmMedio?: number | null;
  ctrMedio: number | null;
  connectRate?: number | null;
  impressioesTotal: number | null;
  cliquesTotal: number | null;
  landingPageViewsTotal?: number | null;
  cpcMedio?: number | null;
  leadsTotal: number | null;
  cpaMedio: number | null;
  roasMedio?: number | null;
  reconciliationStatus?: 'VALID' | 'WARNING' | 'ERROR' | 'INCOMPLETE';
  totalCampaigns?: number;
}

export interface MetaSyncDiagnostics {
  tokenOwnerId?: string;
  tokenOwnerName?: string;
  isFallbackSystemToken: boolean;
  grantedPermissions: string[];
  directAccountsCount: number;
  businessesCount: number;
  bmAccountsCount: number;
  totalAccountsCount: number;
  warnings: string[];
  syncedAt: string;
}

export interface MetaConfig {
  isConnected: boolean;
  accessToken: string;
  selectedAccountId: string;
  accountName: string;
  currency?: string;
  apiVersion?: string;
  lastSyncedAt?: string;
  businessManagerId?: string;
  businessManagerName?: string;
  lastValidationAt: string;
  tokenSource?: 'facebook_oauth' | 'manual_token' | 'system_user';
  tokenExpiresAt?: string | null;
  fbUserId?: string | null;
  fbUserName?: string | null;
  fbAvatarUrl?: string | null;
  grantedPermissions?: string[];
}
