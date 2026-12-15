-- TABELA 1: CACHE ROTATIVO (SNAPSHOTS DIÁRIOS)
CREATE TABLE IF NOT EXISTS meta_daily_insights (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    ad_account_id VARCHAR(255) NOT NULL,
    campaign_id VARCHAR(255) NOT NULL,
    date DATE NOT NULL,
    spend NUMERIC(10, 2) DEFAULT 0,
    impressions INTEGER DEFAULT 0,
    inline_link_clicks INTEGER DEFAULT 0,
    actions JSONB DEFAULT '{}'::jsonb,
    cost_per_action_type JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    UNIQUE(ad_account_id, campaign_id, date)
);

-- Indexação para buscas em milissegundos
CREATE INDEX IF NOT EXISTS idx_meta_insights_date ON meta_daily_insights(date);
CREATE INDEX IF NOT EXISTS idx_meta_insights_campaign ON meta_daily_insights(campaign_id);

-- Ativar Segurança (RLS)
ALTER TABLE meta_daily_insights ENABLE ROW LEVEL SECURITY;

-- Política: Permitir leitura/escrita para usuários autenticados ou acessos via API Key
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable read access for all users' AND tablename = 'meta_daily_insights') THEN
        CREATE POLICY "Enable read access for all users" ON meta_daily_insights FOR SELECT USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable insert/update for service role' AND tablename = 'meta_daily_insights') THEN
        CREATE POLICY "Enable insert/update for service role" ON meta_daily_insights FOR ALL USING (true);
    END IF;
END $$;


-- TABELA 2: VISUALIZAÇÕES SALVAS DO DASHBOARD (VIEWS)
CREATE TABLE IF NOT EXISTS user_saved_views (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID, -- Referência futura ao auth.users
    name VARCHAR(255) NOT NULL,
    description TEXT,
    config JSONB NOT NULL, -- Guardará a estrutura de filtros, ordenação e colunas
    is_default BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Ativar Segurança (RLS)
ALTER TABLE user_saved_views ENABLE ROW LEVEL SECURITY;

-- Política temporária
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable all access for views' AND tablename = 'user_saved_views') THEN
        CREATE POLICY "Enable all access for views" ON user_saved_views FOR ALL USING (true);
    END IF;
END $$;


-- TABELA 3: STATUS DO NEXUS SYNC (AUTOMATION HEARTBEAT & CRON STATUS)
CREATE TABLE IF NOT EXISTS sys_sync_status (
    id INT PRIMARY KEY DEFAULT 1,
    engine_name VARCHAR(50) DEFAULT 'Nexus Sync',
    last_run TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()),
    status VARCHAR(20) DEFAULT 'SUCCESS', -- 'SUCCESS', 'ERROR', 'RUNNING'
    message TEXT
);

-- Inserir a linha mestre (Singleton)
INSERT INTO sys_sync_status (id, last_run, status, message)
VALUES (1, NOW(), 'SUCCESS', 'Sincronização profunda concluída com sucesso')
ON CONFLICT (id) DO NOTHING;

-- Ativar Segurança (RLS)
ALTER TABLE sys_sync_status ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable all access for sync status' AND tablename = 'sys_sync_status') THEN
        CREATE POLICY "Enable all access for sync status" ON sys_sync_status FOR ALL USING (true);
    END IF;
END $$;


-- TABELA 4: INTEGRAÇÕES DOS USUÁRIOS (PERSISTÊNCIA DE TOKEN DA META API + OAUTH 60 DIAS NO SUPABASE)
CREATE TABLE IF NOT EXISTS user_integrations (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE UNIQUE,
    meta_access_token TEXT,
    token_source VARCHAR(30) DEFAULT 'manual_token',
    token_expires_at TIMESTAMP WITH TIME ZONE,
    fb_user_id VARCHAR(100),
    fb_user_name VARCHAR(255),
    fb_avatar_url TEXT,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Migração idempotente caso a tabela user_integrations já exista no banco
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS token_source VARCHAR(30) DEFAULT 'manual_token';
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS fb_user_id VARCHAR(100);
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS fb_user_name VARCHAR(255);
ALTER TABLE user_integrations ADD COLUMN IF NOT EXISTS fb_avatar_url TEXT;

-- Segurança de Nível de Linha (RLS)
ALTER TABLE user_integrations ENABLE ROW LEVEL SECURITY;

-- Políticas: O usuário só pode ler, inserir e editar o próprio token
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can view own integration' AND tablename = 'user_integrations') THEN
        CREATE POLICY "Users can view own integration" ON user_integrations FOR SELECT USING (auth.uid() = user_id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can insert own integration' AND tablename = 'user_integrations') THEN
        CREATE POLICY "Users can insert own integration" ON user_integrations FOR INSERT WITH CHECK (auth.uid() = user_id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can update own integration' AND tablename = 'user_integrations') THEN
        CREATE POLICY "Users can update own integration" ON user_integrations FOR UPDATE USING (auth.uid() = user_id);
    END IF;
END $$;

-- INJEÇÃO DO TOKEN ADMINISTRATIVO (SEED)
INSERT INTO public.user_integrations (user_id, meta_access_token)
SELECT id, 'EAAUCHCxqlm4BSXktFRiKzq7w1aa9ZC8iZApYGfhQNAdvWAdI48pJ7NWdN9xHHb9C38XuKd6qZBEN74fjlZBqRJE3vd7VPGtUXSMAAoLfVaT3R6DiehWmRuZCRcjefmDslZBfWOZB9uuMrHxWHqe99dMWsIn1zRVOLlAx8mJ6B2YUfoSsCfNL85EpZBZBMLWZBqrwZDZD'
FROM auth.users 
WHERE email = 'viniciusmarinhods@gmail.com'
ON CONFLICT (user_id) 
DO UPDATE SET meta_access_token = EXCLUDED.meta_access_token, updated_at = NOW();


-- TABELA 5: INTEGRAÇÃO CRM (PLANILHA DE LEADS)
CREATE TABLE IF NOT EXISTS crm_leads (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    data_hora TIMESTAMP WITH TIME ZONE,
    nome VARCHAR(255),
    telefone VARCHAR(50),
    email VARCHAR(255) UNIQUE,
    clinica VARCHAR(255),
    especialidade VARCHAR(255),
    objetivo_principal TEXT,
    faturamento VARCHAR(100),
    trafego_pago VARCHAR(100),
    prazo_estimado VARCHAR(100),
    score_pontos INTEGER DEFAULT 0,
    tipo_lead VARCHAR(50),
    campaign_id VARCHAR(255), -- ID vindo do Meta
    adset_id VARCHAR(255),    -- ID vindo do Meta
    ad_id VARCHAR(255),       -- ID vindo do Meta
    sdr VARCHAR(100),
    agendamento VARCHAR(20),  -- 'Sim', 'Não', etc.
    venda VARCHAR(20),        -- 'Sim', 'Não', etc.
    valor_conversao NUMERIC(10, 2) DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Constraint UNIQUE para garantir o funcionamento do ON CONFLICT (email) no Upsert
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'crm_leads_email_key') THEN
        ALTER TABLE crm_leads ADD CONSTRAINT crm_leads_email_key UNIQUE (email);
    END IF;
END $$;

-- Indexação para buscas rápidas no dashboard
CREATE INDEX IF NOT EXISTS idx_crm_leads_campaign ON crm_leads(campaign_id);
CREATE INDEX IF NOT EXISTS idx_crm_leads_email ON crm_leads(email);
CREATE INDEX IF NOT EXISTS idx_crm_leads_telefone ON crm_leads(telefone);

-- Ativar Segurança (RLS)
ALTER TABLE crm_leads ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable full access for authenticated users' AND tablename = 'crm_leads') THEN
        CREATE POLICY "Enable full access for authenticated users" ON crm_leads FOR ALL USING (auth.role() = 'authenticated');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable read access for all on crm_leads' AND tablename = 'crm_leads') THEN
        CREATE POLICY "Enable read access for all on crm_leads" ON crm_leads FOR SELECT USING (true);
    END IF;
END $$;


-- ============================================================================
-- TABELA 6: CARTEIRA ATIVA DE CLIENTES DA AGÊNCIA (AGENCY PORTFOLIO)
-- ============================================================================
CREATE TABLE IF NOT EXISTS agency_portfolio (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    account_id VARCHAR(255) NOT NULL UNIQUE,
    account_name VARCHAR(255) NOT NULL,
    is_active BOOLEAN DEFAULT true,
    added_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agency_portfolio_account ON agency_portfolio(account_id);

ALTER TABLE agency_portfolio ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable all access for agency_portfolio' AND tablename = 'agency_portfolio') THEN
        CREATE POLICY "Enable all access for agency_portfolio" ON agency_portfolio FOR ALL USING (true);
    END IF;
END $$;


-- ============================================================================
-- TABELA 7: CONFIGURAÇÕES DE SAÚDE POR CLIENTE / PROJETO (TORRE DE CONTROLE)
-- ============================================================================
CREATE TABLE IF NOT EXISTS account_settings (
    account_id VARCHAR(255) PRIMARY KEY,
    display_name VARCHAR(255),
    bm_id VARCHAR(100),
    bm_name VARCHAR(255),
    manager_name VARCHAR(120),
    goals_project_name VARCHAR(255),
    goals_synced_at TIMESTAMP WITH TIME ZONE,
    payment_mode VARCHAR(20) DEFAULT 'auto', -- 'auto' | 'prepay' | 'postpay'
    meta_cpl NUMERIC(10, 2),
    meta_cps NUMERIC(10, 2),
    alert_days_threshold NUMERIC(4, 1) DEFAULT 3,
    claude_project_url TEXT,
    last_sale_date DATE,
    days_without_sale INTEGER,
    monthly_consultas INTEGER,
    sales_synced_at TIMESTAMP WITH TIME ZONE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Migração idempotente caso a tabela account_settings já exista no banco
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS display_name VARCHAR(255);
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS bm_id VARCHAR(100);
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS bm_name VARCHAR(255);
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS manager_name VARCHAR(120);
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS goals_project_name VARCHAR(255);
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS goals_synced_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS payment_mode VARCHAR(20) DEFAULT 'auto';
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS meta_cps NUMERIC(10, 2);
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS alert_days_threshold NUMERIC(4, 1) DEFAULT 3;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS claude_project_url TEXT;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS last_sale_date DATE;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS days_without_sale INTEGER;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS monthly_consultas INTEGER;
ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS sales_synced_at TIMESTAMP WITH TIME ZONE;

ALTER TABLE account_settings ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable all access for account_settings' AND tablename = 'account_settings') THEN
        CREATE POLICY "Enable all access for account_settings" ON account_settings FOR ALL USING (true);
    END IF;
END $$;


-- ============================================================================
-- TABELA 8: REGISTRO DE MÚLTIPLAS BUSINESS MANAGERS (MULTI-BM)
-- ============================================================================
CREATE TABLE IF NOT EXISTS meta_bm_connections (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    bm_id VARCHAR(100) NOT NULL UNIQUE,
    bm_name VARCHAR(255) NOT NULL,
    access_token TEXT, -- Opcional: se vazio, utiliza o token principal do usuário
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_meta_bm_connections_bm_id ON meta_bm_connections(bm_id);

ALTER TABLE meta_bm_connections ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable all access for meta_bm_connections' AND tablename = 'meta_bm_connections') THEN
        CREATE POLICY "Enable all access for meta_bm_connections" ON meta_bm_connections FOR ALL USING (true);
    END IF;
END $$;


-- ============================================================================
-- TABELA 9: HISTÓRICO DE SINCRONIZAÇÕES DO AGENTE DO GOALS (DOM E QUA 23:59)
-- ============================================================================
CREATE TABLE IF NOT EXISTS goals_sync_runs (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    status VARCHAR(20) NOT NULL DEFAULT 'SUCCESS', -- 'SUCCESS' | 'PARTIAL' | 'ERROR'
    source VARCHAR(40) DEFAULT 'goals_agent', -- 'goals_agent' | 'manual_import'
    total_projects INTEGER DEFAULT 0,
    matched_accounts INTEGER DEFAULT 0,
    unmatched_projects JSONB DEFAULT '[]'::jsonb,
    managers_summary JSONB DEFAULT '{}'::jsonb,
    schedule_label VARCHAR(120) DEFAULT 'Domingo e Quarta às 23:59',
    notes TEXT,
    synced_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_goals_sync_runs_synced_at ON goals_sync_runs(synced_at DESC);

ALTER TABLE goals_sync_runs ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable all access for goals_sync_runs' AND tablename = 'goals_sync_runs') THEN
        CREATE POLICY "Enable all access for goals_sync_runs" ON goals_sync_runs FOR ALL USING (true);
    END IF;
END $$;


-- ============================================================================
-- TABELA 10: REGISTRO DIÁRIO DE VENDAS/CONSULTAS E LEADS DO GOALS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.goals_daily_sales (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    account_id VARCHAR(255) NOT NULL,
    goals_project_name VARCHAR(255) NOT NULL,
    sale_date DATE NOT NULL,
    consultas INTEGER NOT NULL DEFAULT 0,
    revenue NUMERIC(12, 2) DEFAULT 0,
    leads INTEGER, -- Leads recebidos no Funil de Vendas por SDR (Dashboard > Visão Geral)
    synced_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    UNIQUE(account_id, sale_date)
);

ALTER TABLE public.goals_daily_sales ADD COLUMN IF NOT EXISTS leads INTEGER;

CREATE INDEX IF NOT EXISTS idx_goals_daily_sales_date ON public.goals_daily_sales(sale_date DESC);
CREATE INDEX IF NOT EXISTS idx_goals_daily_sales_account ON public.goals_daily_sales(account_id, sale_date DESC);

ALTER TABLE public.goals_daily_sales ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Enable all access for goals_daily_sales' AND tablename = 'goals_daily_sales') THEN
        CREATE POLICY "Enable all access for goals_daily_sales" ON public.goals_daily_sales FOR ALL USING (true);
    END IF;
END $$;




