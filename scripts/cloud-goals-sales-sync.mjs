#!/usr/bin/env node
/**
 * Vistoria Diária em Nuvem — Goals -> DashTF (Sem Venda / Consultas)
 * Roda no GitHub Actions todos os dias às 00:01 e 12:59 (America/Sao_Paulo).
 *
 * O que faz:
 * 1. Faz login no Goals (https://goals.dottech.ai) usando GOALS_EMAIL / GOALS_PASSWORD.
 * 2. Abre /vendas-do-dia (abas Consultas -> Por projeto e Consultas -> Sem venda) e /dashboard
 *    (Este mês + Mês anterior) capturando passivamente `projects` e `daily_metrics` (consultation_sales)
 *    + a tabela oficial "Sem venda" do Goals.
 * 3. Calcula `last_sale_date`, `days_without_sale` e `monthly_consultas` para cada projeto comercial.
 * 4. Atualiza `account_settings` no Supabase do DashTF (preservando contas só tráfego com null).
 */

import { chromium } from 'playwright';

const GOALS_BASE = (process.env.GOALS_URL || 'https://goals.dottech.ai').replace(/\/+$/, '');
const GOALS_EMAIL = (process.env.GOALS_EMAIL || '').trim();
const GOALS_PASSWORD = (process.env.GOALS_PASSWORD || '').trim();

const SUPABASE_URL =
  process.env.VITE_SUPABASE_URL || 'https://aczsouypqgjlrqdmrtwq.supabase.co';
const SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFjenNvdXlwcWdqbHJxZG1ydHdxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODcxMDQ0MzUsImV4cCI6MjEwMjY4MDQzNX0.3SCk-WeS9T5sTPP8R9McTXq5WY43cigcUC9H5kEAf7c';

function getTodayBrtStr() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function normalizeKey(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function stripParenthetical(str) {
  return String(str || '')
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .trim();
}

function diffCalendarDays(fromIso, toIso) {
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  const fromMs = Date.UTC(fy, fm - 1, fd);
  const toMs = Date.UTC(ty, tm - 1, td);
  return Math.round((toMs - fromMs) / 86400000);
}

/**
 * Fórmula oficial do Goals ("Sem vender"):
 * Dias completos sem venda excluindo o dia de hoje (ex.: última venda 01/12 em 15/12 = 13 dias;
 * venda hoje ou ontem = 0 dias).
 */
function calcGoalsDaysWithoutSale(lastSaleIso, todayIso) {
  if (!lastSaleIso) return null;
  const diff = diffCalendarDays(lastSaleIso, todayIso);
  if (diff <= 0) return 0;
  return Math.max(0, diff - 1);
}

function parseDdMmToIso(raw, todayIso) {
  const cleaned = String(raw || '').trim();
  const fullMatch = cleaned.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/);
  if (fullMatch) {
    const day = fullMatch[1];
    const month = fullMatch[2];
    const year = fullMatch[3].length === 2 ? `20${fullMatch[3]}` : fullMatch[3];
    return `${year}-${month}-${day}`;
  }
  const shortMatch = cleaned.match(/^(\d{2})\/(\d{2})$/);
  if (!shortMatch) return null;
  const day = parseInt(shortMatch[1], 10);
  const month = parseInt(shortMatch[2], 10);
  const [curYear, curMonth, curDay] = todayIso.split('-').map(Number);
  let year = curYear;
  if (month > curMonth || (month === curMonth && day > curDay)) {
    year = curYear - 1;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseSemVenderDays(raw) {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (!cleaned || cleaned === '-' || cleaned === '—') return null;
  if (/mais de 12 meses|nunca|sem venda/i.test(cleaned)) return 365;
  const m = cleaned.match(/(\d+)\s*dia/);
  if (m) return parseInt(m[1], 10);
  const numOnly = cleaned.match(/^(\d+)$/);
  if (numOnly) return parseInt(numOnly[1], 10);
  return null;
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

async function loginToGoals(page) {
  console.log('🔐 Acessando Goals para autenticação...');
  await page.goto(`${GOALS_BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(1200);

  if (!page.url().includes('/login')) {
    console.log('✅ Sessão já autenticada.');
    return;
  }

  const emailInput = page
    .locator('input[type="email"], input[name*="mail" i], input[placeholder*="email" i]')
    .first();
  const passInput = page.locator('input[type="password"]').first();

  await emailInput.waitFor({ state: 'visible', timeout: 20000 });
  await emailInput.fill(GOALS_EMAIL);
  await passInput.fill(GOALS_PASSWORD);

  const submitBtn = page
    .locator('button[type="submit"]')
    .or(page.getByRole('button', { name: /entrar|acessar|login/i }))
    .first();
  await submitBtn.click();

  await page.waitForURL(url => !url.toString().includes('/login'), { timeout: 30000 });
  await page.waitForTimeout(1500);
  console.log(`✅ Login concluído no Goals (${page.url()})`);
}

async function main() {
  if (!GOALS_EMAIL || !GOALS_PASSWORD) {
    console.error('❌ Defina os secrets GOALS_EMAIL e GOALS_PASSWORD antes de executar.');
    process.exit(1);
  }

  const todayIso = getTodayBrtStr();
  const currentMonthPrefix = todayIso.slice(0, 7); // YYYY-MM
  console.log(`📅 Iniciando vistoria diária de vendas/consultas (hoje BRT: ${todayIso})...`);

  // Estruturas capturadas passivamente das respostas da própria sessão autenticada do Goals
  const projectIdToName = new Map();
  // Map<projectId, Map<metricDate, { consultation_sales: number }>>
  const dailyByProject = new Map();
  const seenResponseUrls = new Set();

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo'
  });
  const page = await context.newPage();

  page.on('response', async res => {
    try {
      const url = res.url();
      if (!url.includes('/rest/v1/')) return;
      if (res.status() < 200 || res.status() >= 300) return;

      if (url.includes('/rest/v1/projects')) {
        const json = await res.json().catch(() => null);
        if (Array.isArray(json)) {
          for (const p of json) {
            if (p?.id && p?.name) {
              projectIdToName.set(String(p.id), String(p.name).trim());
            }
          }
        }
      } else if (url.includes('/rest/v1/daily_metrics')) {
        // Evita re-somar o mesmo endpoint paginado caso dispare duas vezes
        const isFirstSeenUrl = !seenResponseUrls.has(url);
        seenResponseUrls.add(url);
        const json = await res.json().catch(() => null);
        if (Array.isArray(json)) {
          // Agrupa por (project_id, metric_date) dentro desta resposta específica
          const batchSum = new Map();
          for (const row of json) {
            const pid = row?.project_id ? String(row.project_id) : '';
            const mDate = row?.metric_date ? String(row.metric_date).slice(0, 10) : '';
            if (!pid || !/^\d{4}-\d{2}-\d{2}$/.test(mDate)) continue;
            const consultas = Number(row?.consultation_sales) || 0;
            const key = `${pid}::${mDate}`;
            batchSum.set(key, (batchSum.get(key) || 0) + consultas);
          }

          for (const [key, consultas] of batchSum.entries()) {
            const [pid, mDate] = key.split('::');
            if (!dailyByProject.has(pid)) dailyByProject.set(pid, new Map());
            const dateMap = dailyByProject.get(pid);
            const prev = dateMap.get(mDate) || 0;
            // Se a mesma data vier em outra página/tela, usa o maior valor consolidado sem duplicar
            dateMap.set(mDate, isFirstSeenUrl ? Math.max(prev, consultas) : Math.max(prev, consultas));
          }
        }
      }
    } catch {
      // ignora respostas não-JSON
    }
  });

  // Dados lidos direto das tabelas DOM de /vendas-do-dia
  const semVendaByProjectKey = new Map();
  const soldTodayProjectKeys = new Set();
  const commercialKnownKeys = new Set();

  try {
    await loginToGoals(page);

    // 1. Acessa /vendas-do-dia (carrega daily_metrics 30-60d + Por projeto + Sem venda)
    console.log('📊 [1/2] Inspecionando Dashboard > Vendas do Dia (/vendas-do-dia)...');
    await page.goto(`${GOALS_BASE}/vendas-do-dia`, {
      waitUntil: 'domcontentloaded',
      timeout: 45000
    });
    await page.waitForTimeout(3500);

    // Lê tabelas da sub-aba padrão "Por projeto" (quem vendeu hoje + quem não vendeu hoje)
    const porProjetoTables = page.locator('table');
    const tablesCount = await porProjetoTables.count();
    for (let t = 0; t < tablesCount; t++) {
      const tbl = porProjetoTables.nth(t);
      const headers = (await tbl.locator('thead th').allInnerTexts()).map(h =>
        normalizeKey(h)
      );
      const rows = tbl.locator('tbody tr');
      const rCount = await rows.count();
      const hasConsultasCol = headers.some(h => h.includes('consultas'));
      const hasSituacaoCol = headers.some(h => h.includes('situacao'));

      for (let r = 0; r < rCount; r++) {
        const cells = (await rows.nth(r).locator('td').allInnerTexts()).map(c => c.trim());
        if (cells.length === 0) continue;
        const projName = cells[0];
        if (!projName || /^total$/i.test(projName)) continue;
        const pKey = normalizeKey(projName);
        commercialKnownKeys.add(pKey);

        if (hasConsultasCol && cells.length >= 4) {
          const consMatch = (cells[3] || '').match(/(\d+)/);
          const consNum = consMatch ? parseInt(consMatch[1], 10) : 0;
          if (consNum > 0) {
            soldTodayProjectKeys.add(pKey);
          }
        } else if (hasSituacaoCol) {
          // Já adicionado a commercialKnownKeys
        }
      }
    }

    // Clica na sub-aba "Sem venda" sob Consultas
    const semVendaTab = page
      .getByRole('tab', { name: /^Sem venda$/i })
      .or(page.getByRole('button', { name: /^Sem venda$/i }))
      .first();
    if ((await semVendaTab.count()) > 0) {
      await semVendaTab.click();
      await page.waitForTimeout(2200);

      const svRows = page.locator('table tbody tr');
      const svCount = await svRows.count();
      console.log(`🔎 Encontradas ${svCount} linhas na aba "Consultas > Sem venda".`);

      for (let i = 0; i < svCount; i++) {
        const cells = (await svRows.nth(i).locator('td').allInnerTexts()).map(c => c.trim());
        if (cells.length < 13) continue;
        const projectName = cells[2];
        if (!projectName) continue;

        const monthlyConsultas = parseInt(cells[6].replace(/\D/g, ''), 10) || 0;
        const lastSaleRaw = cells[11];
        const semVenderRaw = cells[12];

        const lastSaleDate = parseDdMmToIso(lastSaleRaw, todayIso);
        const daysWithout =
          parseSemVenderDays(semVenderRaw) ?? calcGoalsDaysWithoutSale(lastSaleDate, todayIso);

        const pKey = normalizeKey(projectName);
        commercialKnownKeys.add(pKey);

        const prev = semVendaByProjectKey.get(pKey);
        if (!prev) {
          semVendaByProjectKey.set(pKey, {
            project_name: projectName,
            last_sale_date: lastSaleDate,
            days_without_sale: daysWithout,
            monthly_consultas: monthlyConsultas,
            sem_vender_raw: semVenderRaw
          });
        } else {
          // Se o projeto aparece em mais de 1 SDR, mantém a venda mais recente (menor dias sem venda) e soma consultas do mês
          const bestLastSale =
            prev.last_sale_date && lastSaleDate
              ? prev.last_sale_date >= lastSaleDate
                ? prev.last_sale_date
                : lastSaleDate
              : prev.last_sale_date || lastSaleDate;
          const bestDays =
            prev.days_without_sale !== null && daysWithout !== null
              ? Math.min(prev.days_without_sale, daysWithout)
              : prev.days_without_sale ?? daysWithout;

          semVendaByProjectKey.set(pKey, {
            project_name: prev.project_name,
            last_sale_date: bestLastSale,
            days_without_sale: bestDays,
            monthly_consultas: prev.monthly_consultas + monthlyConsultas,
            sem_vender_raw: prev.sem_vender_raw
          });
        }
      }
    } else {
      console.warn('⚠️ Sub-aba "Sem venda" não encontrada; seguindo com daily_metrics do /dashboard.');
    }

    // 2. Acessa /dashboard (Este mês + Mês anterior) para capturar daily_metrics de TODOS os projetos comerciais (inclusive ocultos em /vendas-do-dia)
    console.log('📈 [2/2] Capturando histórico diário de consultas em /dashboard (Este mês + Mês anterior)...');
    await page.goto(`${GOALS_BASE}/dashboard`, {
      waitUntil: 'domcontentloaded',
      timeout: 45000
    });
    await page.waitForTimeout(3000);

    // Seleciona "Mês anterior" para cobrir até 60 dias de histórico diário de consultas
    const periodBtn = page
      .locator('main button')
      .filter({ hasText: /\d{2}\/\d{2}\/\d{2}\s*-\s*\d{2}\/\d{2}\/\d{2}/ })
      .first();
    if ((await periodBtn.count()) > 0) {
      await periodBtn.click();
      await page.waitForTimeout(400);
      const prevMonthOpt = page.getByText('Mês anterior', { exact: true }).first();
      if ((await prevMonthOpt.count()) > 0) {
        await prevMonthOpt.click();
        await page.waitForTimeout(400);
        const filtrarBtn = page.getByRole('button', { name: 'Filtrar', exact: true }).first();
        if ((await filtrarBtn.count()) > 0) {
          await filtrarBtn.click();
        }
        await page.waitForTimeout(3000);
      } else {
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  } finally {
    await browser.close();
  }

  console.log(
    `📦 Capturados ${projectIdToName.size} projetos e histórico diário de ${dailyByProject.size} projetos via daily_metrics + ${semVendaByProjectKey.size} projetos na aba Sem venda.`
  );

  // 3. Consolida mapa final por projeto comercial (combina daily_metrics + tabela Sem venda + vendas de hoje)
  const consolidatedByKey = new Map();

  for (const [pid, dateMap] of dailyByProject.entries()) {
    const pName = projectIdToName.get(pid);
    if (!pName) continue;
    const pKey = normalizeKey(pName);
    commercialKnownKeys.add(pKey);

    let lastSaleDate = null;
    let monthlyConsultas = 0;

    for (const [mDate, consultas] of dateMap.entries()) {
      if (mDate.startsWith(currentMonthPrefix)) {
        monthlyConsultas += consultas;
      }
      if (consultas > 0 && (!lastSaleDate || mDate > lastSaleDate)) {
        lastSaleDate = mDate;
      }
    }

    const daysWithout = lastSaleDate ? calcGoalsDaysWithoutSale(lastSaleDate, todayIso) : null;

    consolidatedByKey.set(pKey, {
      project_name: pName,
      last_sale_date: lastSaleDate,
      days_without_sale: daysWithout,
      monthly_consultas: monthlyConsultas,
      source: 'daily_metrics'
    });
  }

  // Mescla com a tabela oficial "Sem venda" do Goals (cobre inclusive projetos > 60 dias sem venda!)
  for (const [pKey, sv] of semVendaByProjectKey.entries()) {
    const existing = consolidatedByKey.get(pKey);
    if (!existing) {
      consolidatedByKey.set(pKey, {
        project_name: sv.project_name,
        last_sale_date: sv.last_sale_date,
        days_without_sale: sv.days_without_sale,
        monthly_consultas: sv.monthly_consultas,
        source: 'sem_venda_table'
      });
    } else {
      // Se daily_metrics encontrou venda mais recente, prevalece daily_metrics; se daily_metrics não achou nos últimos 60d, usa a tabela Sem venda
      let bestLastSale = existing.last_sale_date;
      let bestDays = existing.days_without_sale;

      if (sv.last_sale_date && (!bestLastSale || sv.last_sale_date > bestLastSale)) {
        bestLastSale = sv.last_sale_date;
        bestDays = sv.days_without_sale ?? calcGoalsDaysWithoutSale(sv.last_sale_date, todayIso);
      } else if (bestDays === null && sv.days_without_sale !== null) {
        bestDays = sv.days_without_sale;
      }

      consolidatedByKey.set(pKey, {
        project_name: existing.project_name,
        last_sale_date: bestLastSale,
        days_without_sale: bestDays,
        monthly_consultas: Math.max(existing.monthly_consultas || 0, sv.monthly_consultas || 0),
        source: 'merged'
      });
    }
  }

  // Projetos que venderam consulta hoje na aba "Por projeto" ficam explicitamente com 0 dias sem venda
  for (const pKey of soldTodayProjectKeys) {
    const existing = consolidatedByKey.get(pKey);
    consolidatedByKey.set(pKey, {
      project_name: existing?.project_name || pKey,
      last_sale_date: todayIso,
      days_without_sale: 0,
      monthly_consultas: Math.max(1, existing?.monthly_consultas || 1),
      source: 'sold_today'
    });
  }

  // 4. Carrega contas ativas do DashTF no Supabase e faz o match por nome do projeto no Goals
  const settingsRes = await sbFetch(
    '/rest/v1/account_settings?select=account_id,display_name,goals_project_name,meta_cpl,last_sale_date,days_without_sale,monthly_consultas'
  );

  if (!settingsRes.ok) {
    const msg = JSON.stringify(settingsRes.data);
    if (msg.includes('42703') || msg.includes('last_sale_date') || msg.includes('days_without_sale')) {
      console.error(
        '❌ As colunas de vendas ainda não existem em public.account_settings no Supabase. Execute o SQL de migração (last_sale_date, days_without_sale, monthly_consultas, sales_synced_at) primeiro.'
      );
      process.exit(1);
    }
    throw new Error(`Erro ao ler account_settings: ${msg}`);
  }

  const settingsRows = Array.isArray(settingsRes.data) ? settingsRes.data : [];

  function findSalesMatch(row) {
    const candidates = [
      row.goals_project_name,
      stripParenthetical(row.goals_project_name),
      row.display_name,
      stripParenthetical(row.display_name)
    ]
      .map(normalizeKey)
      .filter(Boolean);

    for (const key of candidates) {
      if (consolidatedByKey.has(key)) {
        return consolidatedByKey.get(key);
      }
    }

    // Fallback leve por prefixo antes de " - " (ex.: "Dr. Molino - Blefaro")
    for (const key of candidates) {
      const prefix = key.split(' - ')[0].trim();
      if (prefix.length >= 6 && consolidatedByKey.has(prefix)) {
        return consolidatedByKey.get(prefix);
      }
      for (const [k, val] of consolidatedByKey.entries()) {
        if (k.startsWith(`${key} - `) || key.startsWith(`${k} - `)) {
          return val;
        }
      }
    }
    return null;
  }

  const nowIso = new Date().toISOString();
  let updatedCount = 0;
  let noSale3Plus = 0;
  let noSale7Plus = 0;
  let noSale14Plus = 0;
  let trafficOnlySkipped = 0;

  for (const row of settingsRows) {
    const match = findSalesMatch(row);
    if (!match) {
      trafficOnlySkipped++;
      continue;
    }

    let finalLastSale = match.last_sale_date;
    let finalDays = match.days_without_sale;
    const finalMonthly = match.monthly_consultas ?? null;

    // Rede de segurança por delta: se não temos data mas monthly_consultas aumentou desde o último snapshot, houve venda hoje!
    if (
      !finalLastSale &&
      finalMonthly !== null &&
      typeof row.monthly_consultas === 'number' &&
      finalMonthly > row.monthly_consultas
    ) {
      finalLastSale = todayIso;
      finalDays = 0;
    } else if (finalDays === null && row.last_sale_date) {
      // Preserva a última data de venda conhecida se os últimos 60 dias estão zerados
      finalLastSale = String(row.last_sale_date).slice(0, 10);
      finalDays = calcGoalsDaysWithoutSale(finalLastSale, todayIso);
    } else if (finalDays === null && finalMonthly === 0) {
      // Projeto comercial ativo no Goals com 0 consultas em 60 dias
      finalDays = 60;
    }

    const patchRes = await sbFetch(
      `/rest/v1/account_settings?account_id=eq.${encodeURIComponent(row.account_id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          last_sale_date: finalLastSale || null,
          days_without_sale: finalDays,
          monthly_consultas: finalMonthly,
          sales_synced_at: nowIso
        })
      }
    );

    if (patchRes.ok) {
      updatedCount++;
      if (typeof finalDays === 'number' && finalDays >= 3) noSale3Plus++;
      if (typeof finalDays === 'number' && finalDays >= 7) noSale7Plus++;
      if (typeof finalDays === 'number' && finalDays >= 14) noSale14Plus++;
    } else {
      console.warn(`⚠️ Falha ao atualizar ${row.account_id} (${row.display_name}):`, patchRes.data);
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        today_brt: todayIso,
        goals_projects_inspected: consolidatedByKey.size,
        dashtf_accounts_updated: updatedCount,
        traffic_only_skipped: trafficOnlySkipped,
        sem_venda_3_plus: noSale3Plus,
        sem_venda_7_plus: noSale7Plus,
        sem_venda_14_plus: noSale14Plus,
        synced_at: nowIso
      },
      null,
      2
    )
  );
}

main().catch(err => {
  console.error('❌ Falha na vistoria diária de vendas do Goals:', err);
  process.exit(1);
});
