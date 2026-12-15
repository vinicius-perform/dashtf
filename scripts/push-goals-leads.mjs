#!/usr/bin/env node
/**
 * Persiste leads diários auditados do Goals (Funil de Vendas por SDR → TOTAL Leads)
 * na tabela `public.goals_daily_sales` preservando `consultas` e `revenue` já existentes.
 *
 * Pré-requisito único no Supabase SQL Editor:
 *   ALTER TABLE public.goals_daily_sales ADD COLUMN IF NOT EXISTS leads INTEGER;
 *
 * Uso:
 *   node scripts/push-goals-leads.mjs
 */

const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://aczsouypqgjlrqdmrtwq.supabase.co').replace(/\/$/, '');
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFjenNvdXlwcWdqbHJxZG1ydHdxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODcxMDQ0MzUsImV4cCI6MjEwMjY4MDQzNX0.3SCk-WeS9T5sTPP8R9McTXq5WY43cigcUC9H5kEAf7c';

const SAMARA_ACCOUNT_ID = '7836217066507712';
const SAMARA_PROJECT_NAME = 'Dra. Samara Pighinelli';

const SAMARA_DAILY_LEADS = {
  '2026-11-16': 42,
  '2026-11-17': 21,
  '2026-11-18': 30,
  '2026-11-19': 25,
  '2026-11-20': 24,
  '2026-11-21': 34,
  '2026-11-22': 31,
  '2026-11-23': 37,
  '2026-11-24': 32,
  '2026-11-25': 27,
  '2026-11-26': 35,
  '2026-11-27': 42,
  '2026-11-28': 25,
  '2026-11-29': 18,
  '2026-11-30': 30,
  '2026-12-01': 76,
  '2026-12-02': 52,
  '2026-12-03': 66,
  '2026-12-04': 51,
  '2026-12-05': 52,
  '2026-12-06': 45,
  '2026-12-07': 27,
  '2026-12-08': 40,
  '2026-12-09': 24,
  '2026-12-10': 23,
  '2026-12-11': 17,
  '2026-12-12': 25,
  '2026-12-13': 21,
  '2026-12-14': 23,
  '2026-12-15': 0
};

async function sbRequest(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { ok: res.ok, status: res.status, data: json };
}

async function main() {
  // 1. Lê registros existentes da Dra. Samara para preservar consultas e revenue
  const existingRes = await sbRequest(
    `goals_daily_sales?account_id=eq.${SAMARA_ACCOUNT_ID}&select=sale_date,consultas,revenue`
  );
  if (!existingRes.ok) {
    console.error('Erro ao ler public.goals_daily_sales:', existingRes.status, existingRes.data);
    process.exit(1);
  }

  const existingByDate = new Map();
  for (const row of existingRes.data || []) {
    if (row?.sale_date) {
      existingByDate.set(String(row.sale_date).slice(0, 10), {
        consultas: Number(row.consultas) || 0,
        revenue: Number(row.revenue) || 0
      });
    }
  }

  const nowIso = new Date().toISOString();
  const payload = Object.entries(SAMARA_DAILY_LEADS).map(([sale_date, leads]) => {
    const prev = existingByDate.get(sale_date);
    return {
      account_id: SAMARA_ACCOUNT_ID,
      goals_project_name: SAMARA_PROJECT_NAME,
      sale_date,
      consultas: prev ? prev.consultas : 0,
      revenue: prev ? prev.revenue : 0,
      leads,
      synced_at: nowIso
    };
  });

  const upsertRes = await sbRequest('goals_daily_sales?on_conflict=account_id,sale_date', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(payload)
  });

  if (!upsertRes.ok) {
    const msg = JSON.stringify(upsertRes.data);
    if (msg.includes('leads') && (msg.includes('column') || msg.includes('PGRST204'))) {
      console.error(
        'A coluna `leads` ainda não existe em public.goals_daily_sales.\n' +
          'Execute no Supabase SQL Editor:\n' +
          '  ALTER TABLE public.goals_daily_sales ADD COLUMN IF NOT EXISTS leads INTEGER;'
      );
      process.exit(2);
    }
    console.error('Erro no upsert:', upsertRes.status, upsertRes.data);
    process.exit(1);
  }

  const totalLeads = payload.reduce((acc, r) => acc + r.leads, 0);
  console.log(
    `OK: ${payload.length} dias persistidos para ${SAMARA_PROJECT_NAME} (${SAMARA_ACCOUNT_ID}) — total ${totalLeads} leads.`
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
