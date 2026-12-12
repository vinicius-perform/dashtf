#!/usr/bin/env node
/**
 * Envia o JSON de contas extraído do Goals (https://goals.dottech.ai/) para o Supabase do DashTF.
 * Uso: node scripts/push-goals-sync.mjs <caminho-do-arquivo.json>
 *
 * 1) Tenta primeiro a Edge Function `sync-goals-portfolio`
 * 2) Se ainda não tiver sido publicada (404), aplica diretamente nas tabelas do Supabase
 *    (`agency_portfolio`, `account_settings` preservando links do Claude e metas CPL, e `goals_sync_runs`).
 */

import fs from 'node:fs';
import path from 'node:path';

const SUPABASE_URL =
  process.env.VITE_SUPABASE_URL || 'https://aczsouypqgjlrqdmrtwq.supabase.co';
const SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFjenNvdXlwcWdqbHJxZG1ydHdxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODcxMDQ0MzUsImV4cCI6MjEwMjY4MDQzNX0.3SCk-WeS9T5sTPP8R9McTXq5WY43cigcUC9H5kEAf7c';

const KNOWN_MANAGERS = ['Vinicius', 'Jhonattan', 'Maisa', 'Wilhian'];

function normalizeId(raw) {
  return String(raw || '')
    .trim()
    .replace(/^act_/i, '')
    .replace(/\D/g, '');
}

function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function canonicalManager(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return 'Sem gestor';
  const norm = normalizeText(clean);
  for (const m of KNOWN_MANAGERS) {
    if (normalizeText(m) === norm || norm.startsWith(normalizeText(m))) {
      return m;
    }
  }
  return clean;
}

async function sbFetch(endpoint, options = {}) {
  const res = await fetch(`${SUPABASE_URL}${endpoint}`, {
    ...options,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data };
}

async function main() {
  const inputArg = process.argv[2];
  if (!inputArg) {
    console.error('Uso: node scripts/push-goals-sync.mjs <caminho-do-json>');
    process.exit(1);
  }

  const absPath = path.resolve(inputArg);
  const rawContent = fs.readFileSync(absPath, 'utf8');
  const payload = JSON.parse(rawContent);

  const rawAccounts = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.accounts)
    ? payload.accounts
    : [];
  const unmatchedProjects = Array.isArray(payload.unmatched_projects)
    ? [...payload.unmatched_projects]
    : [];
  const replacePortfolio = payload.replace_portfolio !== false;
  const source = payload.source || 'goals_agent';
  const notes = payload.notes || 'Sincronização automática via Agente do Goals';

  const deduped = new Map();
  for (const item of rawAccounts) {
    const id = normalizeId(item.account_id || item.meta_account_id || item.id);
    const clientName = String(
      item.client_name || item.project_name || item.name || ''
    ).trim();
    const managerName = canonicalManager(item.manager_name || item.gestor || '');
    const bmName = item.bm_name ? String(item.bm_name).trim() : null;

    if (id.length < 8) {
      if (clientName) unmatchedProjects.push(`${clientName} (${managerName})`);
      continue;
    }
    const rawCpl = Number(item.meta_cpl);
    deduped.set(id, {
      account_id: id,
      client_name: clientName || `Conta ${id}`,
      manager_name: managerName,
      bm_name: bmName,
      meta_cpl: !isNaN(rawCpl) && rawCpl > 0 ? parseFloat(rawCpl.toFixed(2)) : null
    });
  }

  const matched = Array.from(deduped.values());
  const normalizedPayload = {
    source,
    replace_portfolio: replacePortfolio,
    accounts: matched,
    unmatched_projects: unmatchedProjects,
    notes
  };

  // 1. Tenta Edge Function oficial primeiro
  const fnRes = await sbFetch('/functions/v1/sync-goals-portfolio', {
    method: 'POST',
    body: JSON.stringify(normalizedPayload)
  });

  if (fnRes.ok && fnRes.data?.ok) {
    // Garante que meta_cpl extraído do Goals seja gravado em account_settings mesmo se a Edge Function ainda estiver na v1
    const withCpl = matched.filter(m => m.meta_cpl !== null && m.meta_cpl > 0);
    let patchedCplCount = 0;
    if (withCpl.length > 0) {
      const nowCpl = new Date().toISOString();
      for (const m of withCpl) {
        const patchRes = await sbFetch(
          `/rest/v1/account_settings?account_id=eq.${encodeURIComponent(m.account_id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ meta_cpl: m.meta_cpl, updated_at: nowCpl })
          }
        );
        if (patchRes.ok) patchedCplCount++;
      }
    }
    console.log(
      JSON.stringify({ via: 'edge_function', meta_cpl_updated: patchedCplCount, ...fnRes.data }, null, 2)
    );
    return;
  }

  // 2. Fallback direto via PostgREST do Supabase (caso Edge Function ainda não esteja deployada)
  const now = new Date().toISOString();
  const managersSummary = {};
  for (const m of matched) {
    managersSummary[m.manager_name] = (managersSummary[m.manager_name] || 0) + 1;
  }

  if (matched.length > 0) {
    const activeIds = new Set(matched.map(m => m.account_id));

    if (replacePortfolio) {
      const existing = await sbFetch('/rest/v1/agency_portfolio?select=account_id,is_active');
      if (existing.ok && Array.isArray(existing.data)) {
        const toDeactivate = existing.data
          .filter(r => r.is_active && !activeIds.has(String(r.account_id)))
          .map(r => r.account_id);

        if (toDeactivate.length > 0) {
          const inList = toDeactivate.map(id => `"${id}"`).join(',');
          await sbFetch(
            `/rest/v1/agency_portfolio?account_id=in.(${encodeURIComponent(inList)})`,
            {
              method: 'PATCH',
              body: JSON.stringify({ is_active: false })
            }
          );
        }
      }
    }

    const portfolioRows = matched.map(m => ({
      account_id: m.account_id,
      account_name: m.client_name,
      is_active: true,
      added_at: now
    }));

    const upPort = await sbFetch('/rest/v1/agency_portfolio?on_conflict=account_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(portfolioRows)
    });
    if (!upPort.ok) {
      throw new Error(`Falha ao atualizar agency_portfolio: ${JSON.stringify(upPort.data)}`);
    }

    // Busca configurações existentes para preservar claude_project_url, meta_cpl, etc.
    const existingSetRes = await sbFetch('/rest/v1/account_settings?select=*');
    const settingsById = new Map();
    if (existingSetRes.ok && Array.isArray(existingSetRes.data)) {
      existingSetRes.data.forEach(row => settingsById.set(String(row.account_id), row));
    }

    const settingsRows = matched.map(m => {
      const prev = settingsById.get(m.account_id) || {};
      return {
        account_id: m.account_id,
        display_name: m.client_name || prev.display_name || null,
        bm_id: prev.bm_id || null,
        bm_name: m.bm_name || prev.bm_name || null,
        manager_name: m.manager_name,
        goals_project_name: m.client_name,
        goals_synced_at: now,
        payment_mode: prev.payment_mode || 'auto',
        meta_cpl: m.meta_cpl !== null ? m.meta_cpl : (prev.meta_cpl ?? null),
        meta_cps: prev.meta_cps ?? null,
        alert_days_threshold: prev.alert_days_threshold ?? 3,
        claude_project_url: prev.claude_project_url ?? null,
        updated_at: now
      };
    });

    const upSet = await sbFetch('/rest/v1/account_settings?on_conflict=account_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(settingsRows)
    });
    if (!upSet.ok) {
      throw new Error(
        `Falha ao atualizar account_settings (verifique se rodou o SQL das novas colunas manager_name): ${JSON.stringify(upSet.data)}`
      );
    }
  }

  const status =
    matched.length === 0 ? 'ERROR' : unmatchedProjects.length > 0 ? 'PARTIAL' : 'SUCCESS';
  const runPayload = {
    status,
    source,
    total_projects: rawAccounts.length,
    matched_accounts: matched.length,
    unmatched_projects: unmatchedProjects,
    managers_summary: managersSummary,
    schedule_label: 'Domingo e Quarta às 23:59',
    notes,
    synced_at: now
  };

  await sbFetch('/rest/v1/goals_sync_runs', {
    method: 'POST',
    body: JSON.stringify(runPayload)
  });

  console.log(JSON.stringify({ via: 'rest_fallback', ok: true, ...runPayload }, null, 2));
}

main().catch(err => {
  console.error('❌ Erro ao enviar sincronização do Goals:', err.message || err);
  process.exit(1);
});
