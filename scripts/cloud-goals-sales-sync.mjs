#!/usr/bin/env node
/**
 * Vistoria Diária em Nuvem — Goals (EXCLUSIVAMENTE aba Vendas do Dia) -> DashTF
 * Roda no GitHub Actions todos os dias às 00:01 e 12:59 (America/Sao_Paulo) + 1-clique no painel.
 *
 * O que faz:
 * 1. Faz login no Goals (https://goals.dottech.ai) usando GOALS_EMAIL / GOALS_PASSWORD.
 * 2. Acessa SOMENTE `Dashboard > Vendas do Dia` (`/vendas-do-dia`).
 * 3. Na sub-aba `Consultas → Por projeto`, percorre DIA A DIA do dia 1 do mês atual até hoje
 *    (ex.: 01/12 até 15/12), lendo exatamente as tabelas visíveis (respeitando "Quem aparece em consultas").
 * 4. Na sub-aba `Consultas → Sem venda`, complementa a última data de venda de projetos que ainda
 *    estão com 0 vendas no mês atual (ex.: última venda em mês anterior ou "mais de 12 meses").
 * 5. Registra cada dia (`sale_date`, `consultas`, `revenue`) em `public.goals_daily_sales`
 *    e atualiza `last_sale_date`, `days_without_sale`, `monthly_consultas` e `sales_synced_at`
 *    em `public.account_settings` (limpando projetos que não fazem parte da aba Vendas do Dia).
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

const PT_MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro'
];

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

/**
 * Remove parênteses finais inclusive aninhados (ex.: "Blesk Clinic Center (CA - Blesk (cartão))" -> "Blesk Clinic Center").
 */
function stripParenthetical(str) {
  let s = String(str || '').trim();
  const firstParen = s.indexOf('(');
  if (firstParen > 0) {
    return s.slice(0, firstParen).trim();
  }
  while (/\([^()]*\)/.test(s)) {
    s = s.replace(/\([^()]*\)/g, '').trim();
  }
  return s;
}

function diffCalendarDays(fromIso, toIso) {
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  const fromMs = Date.UTC(fy, fm - 1, fd);
  const toMs = Date.UTC(ty, tm - 1, td);
  return Math.round((toMs - fromMs) / 86400000);
}

/**
 * Regra oficial do Goals ("Sem vender"):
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

function parseBrlCurrency(raw) {
  const text = String(raw || '').replace(/\u00A0/g, ' ').trim();
  const m = text.match(/([\d.,]+)/);
  if (!m) return 0;
  const s = m[1];
  let norm = s;
  const lc = s.lastIndexOf(',');
  const ld = s.lastIndexOf('.');
  if (lc > -1 && ld > -1) {
    norm = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lc > -1) {
    norm = s.length - lc - 1 <= 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (ld > -1) {
    norm = s.length - ld - 1 <= 2 ? s : s.replace(/\./g, '');
  }
  const val = parseFloat(norm);
  return !isNaN(val) && val >= 0 ? parseFloat(val.toFixed(2)) : 0;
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

/**
 * Seleciona um único dia D (1..31) do mês atual no react-day-picker de /vendas-do-dia.
 */
async function selectSingleDayInVendasDoDia(page, dayNum, monthNum, yearNum) {
  const dd = String(dayNum).padStart(2, '0');
  const mm = String(monthNum).padStart(2, '0');
  const yy = String(yearNum).slice(2);
  const targetRange = `${dd}/${mm}/${yy} - ${dd}/${mm}/${yy}`;
  const targetSingle = `${dd}/${mm}/${yy}`;
  const monthLabelRegex = new RegExp(`${PT_MONTHS[monthNum - 1]}.*${yearNum}`, 'i');

  const periodBtn = page
    .locator('main button')
    .filter({ hasText: /\d{2}\/\d{2}\/\d{2}|Selecione o período/i })
    .first();

  const alreadyLabel = (await periodBtn.innerText()).trim();
  if (alreadyLabel === targetRange || alreadyLabel === targetSingle) {
    return true;
  }

  await periodBtn.click();
  const dialog = page.getByRole('dialog').last();
  await dialog.waitFor({ state: 'visible', timeout: 10000 });

  let monthGrid = dialog.getByRole('grid', { name: monthLabelRegex }).first();
  if ((await monthGrid.count()) === 0) {
    monthGrid = dialog.locator('[role="grid"]').first();
  }

  const dayBtn = monthGrid
    .locator('button[name="day"]:not(.day-outside)')
    .filter({ hasText: new RegExp(`^${dayNum}$`) })
    .first();

  if ((await dayBtn.count()) === 0) {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    return false;
  }

  for (let clickAttempt = 0; clickAttempt < 4; clickAttempt++) {
    const curLabel = (await periodBtn.innerText()).trim();
    if (curLabel === targetRange) break;
    await dayBtn.click();
    await page.waitForTimeout(160);
    const afterLabel = (await periodBtn.innerText()).trim();
    if (afterLabel === targetRange) break;
    // No react-day-picker, após limpar e clicar 1 vez fica "DD/MM/YY" (já aplica o dia único)
    if (afterLabel === targetSingle && clickAttempt >= 2) break;
  }

  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  // Aguarda a re-renderização das tabelas em main
  await page.waitForTimeout(450);

  const finalLabel = (await periodBtn.innerText()).trim();
  return finalLabel === targetRange || finalLabel === targetSingle;
}

/**
 * Lê as tabelas visíveis de `Consultas → Por projeto` para o dia atualmente selecionado em /vendas-do-dia.
 */
async function readPorProjetoDaySnapshot(page) {
  const soldProjects = new Map(); // pKey -> { project_name, consultas, revenue }
  const zeroProjects = new Map(); // pKey -> { project_name, situacao }

  const tables = page.locator('main table');
  const tCount = await tables.count();

  for (let t = 0; t < tCount; t++) {
    const tbl = tables.nth(t);
    const headers = (await tbl.locator('thead th').allInnerTexts()).map(h => normalizeKey(h));
    const hasConsultasCol = headers.some(h => h.includes('consultas'));
    const hasSituacaoCol = headers.some(h => h.includes('situacao'));

    const rows = tbl.locator('tbody tr');
    const rCount = await rows.count();

    for (let r = 0; r < rCount; r++) {
      const cells = (await rows.nth(r).locator('td').allInnerTexts()).map(c => c.trim());
      if (cells.length === 0) continue;
      const projName = cells[0];
      if (!projName || /^total$/i.test(projName)) continue;
      const pKey = normalizeKey(projName);

      if (hasConsultasCol && cells.length >= 4) {
        const consMatch = (cells[3] || '').match(/(\d+)/);
        const consultas = consMatch ? parseInt(consMatch[1], 10) : 0;
        const revenue = cells.length >= 5 ? parseBrlCurrency(cells[4]) : 0;
        if (consultas > 0) {
          const prev = soldProjects.get(pKey);
          soldProjects.set(pKey, {
            project_name: projName,
            consultas: (prev?.consultas || 0) + consultas,
            revenue: parseFloat(((prev?.revenue || 0) + revenue).toFixed(2))
          });
        }
      } else if (hasSituacaoCol) {
        zeroProjects.set(pKey, {
          project_name: projName,
          situacao: cells[1] || ''
        });
      }
    }
  }

  return { soldProjects, zeroProjects };
}

async function main() {
  if (!GOALS_EMAIL || !GOALS_PASSWORD) {
    console.error('❌ Defina os secrets GOALS_EMAIL e GOALS_PASSWORD antes de executar.');
    process.exit(1);
  }

  const todayIso = getTodayBrtStr();
  const [curYear, curMonth, curDay] = todayIso.split('-').map(Number);
  console.log(
    `📅 Vistoria exclusiva em Vendas do Dia — registrando dia a dia de 01/${String(curMonth).padStart(2, '0')} até ${String(curDay).padStart(2, '0')}/${String(curMonth).padStart(2, '0')}/${curYear}...`
  );

  // Map<pKey, { project_name: string, daily: Map<YYYY-MM-DD, { consultas: number, revenue: number }> }>
  const projectHistory = new Map();
  // Map<pKey, { project_name, last_sale_date, days_without_sale, monthly_consultas }>
  const semVendaFallback = new Map();

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo'
  });
  const page = await context.newPage();

  try {
    await loginToGoals(page);

    console.log('📊 Acessando Dashboard > Vendas do Dia (/vendas-do-dia)...');
    await page.goto(`${GOALS_BASE}/vendas-do-dia`, {
      waitUntil: 'domcontentloaded',
      timeout: 45000
    });
    await page.locator('main table').first().waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForTimeout(1800);

    // Garante que estamos na aba "Consultas" -> "Por projeto"
    const porProjetoTab = page
      .getByRole('tab', { name: /^Por projeto$/i })
      .or(page.getByRole('button', { name: /^Por projeto$/i }))
      .first();
    if ((await porProjetoTab.count()) > 0) {
      await porProjetoTab.click().catch(() => {});
      await page.waitForTimeout(500);
    }

    // 1. Percorre DIA A DIA do dia 1 até hoje (ex.: 01/12 até 15/12) na aba Vendas do Dia
    for (let day = 1; day <= curDay; day++) {
      const dateIso = `${curYear}-${String(curMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const ok = await selectSingleDayInVendasDoDia(page, day, curMonth, curYear);
      if (!ok) {
        console.warn(`⚠️ Não foi possível selecionar o dia ${dateIso} no calendário.`);
        continue;
      }

      const { soldProjects, zeroProjects } = await readPorProjetoDaySnapshot(page);

      let dayTotalConsultas = 0;
      for (const [pKey, info] of soldProjects.entries()) {
        dayTotalConsultas += info.consultas;
        if (!projectHistory.has(pKey)) {
          projectHistory.set(pKey, { project_name: info.project_name, daily: new Map() });
        }
        projectHistory.get(pKey).daily.set(dateIso, {
          consultas: info.consultas,
          revenue: info.revenue
        });
      }

      for (const [pKey, info] of zeroProjects.entries()) {
        if (!projectHistory.has(pKey)) {
          projectHistory.set(pKey, { project_name: info.project_name, daily: new Map() });
        }
        if (!projectHistory.get(pKey).daily.has(dateIso)) {
          projectHistory.get(pKey).daily.set(dateIso, { consultas: 0, revenue: 0 });
        }
      }

      console.log(
        `   📆 ${dateIso}: ${soldProjects.size} projeto(s) venderam (${dayTotalConsultas} consultas) | ${zeroProjects.size} sem venda no dia`
      );
    }

    // 2. Abre a sub-aba "Sem venda" dentro da própria página /vendas-do-dia
    //    Usada exclusivamente para saber a última venda de projetos que tiveram 0 vendas no mês atual (ex.: > 12 meses ou mês anterior)
    const semVendaTab = page
      .getByRole('tab', { name: /^Sem venda$/i })
      .or(page.getByRole('button', { name: /^Sem venda$/i }))
      .first();

    if ((await semVendaTab.count()) > 0) {
      await semVendaTab.click();
      await page.waitForTimeout(2000);

      const svRows = page.locator('main table tbody tr');
      const svCount = await svRows.count();
      console.log(`🔎 Lendo sub-aba "Consultas → Sem venda" (${svCount} linhas)...`);

      for (let i = 0; i < svCount; i++) {
        const cells = (await svRows.nth(i).locator('td').allInnerTexts()).map(c => c.trim());
        if (cells.length < 13) continue;
        const projectName = cells[2];
        if (!projectName) continue;

        const monthlyConsultas = parseInt(cells[6].replace(/\D/g, ''), 10) || 0;
        const lastSaleDate = parseDdMmToIso(cells[11], todayIso);
        const daysWithout =
          parseSemVenderDays(cells[12]) ?? calcGoalsDaysWithoutSale(lastSaleDate, todayIso);
        const pKey = normalizeKey(projectName);

        if (!projectHistory.has(pKey)) {
          projectHistory.set(pKey, { project_name: projectName, daily: new Map() });
        }

        const prev = semVendaFallback.get(pKey);
        if (!prev) {
          semVendaFallback.set(pKey, {
            project_name: projectName,
            last_sale_date: lastSaleDate,
            days_without_sale: daysWithout,
            monthly_consultas: monthlyConsultas
          });
        } else {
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

          semVendaFallback.set(pKey, {
            project_name: prev.project_name,
            last_sale_date: bestLastSale,
            days_without_sale: bestDays,
            monthly_consultas: prev.monthly_consultas + monthlyConsultas
          });
        }
      }
    }
  } finally {
    await browser.close();
  }

  // 3. Consolida resumo mensal + último dia de venda EXCLUSIVAMENTE a partir dos registros dia a dia de Vendas do Dia
  const allDatesInMonth = [];
  for (let d = 1; d <= curDay; d++) {
    allDatesInMonth.push(
      `${curYear}-${String(curMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    );
  }

  const consolidatedByKey = new Map();
  for (const [pKey, entry] of projectHistory.entries()) {
    let monthlyConsultas = 0;
    let lastSaleInMonth = null;
    const dailySeries = [];

    for (const dateIso of allDatesInMonth) {
      const rec = entry.daily.get(dateIso) || { consultas: 0, revenue: 0 };
      monthlyConsultas += rec.consultas;
      if (rec.consultas > 0) {
        lastSaleInMonth = dateIso;
      }
      dailySeries.push({
        sale_date: dateIso,
        consultas: rec.consultas,
        revenue: rec.revenue
      });
    }

    const sv = semVendaFallback.get(pKey);
    let finalLastSale = lastSaleInMonth;
    let finalDays = lastSaleInMonth ? calcGoalsDaysWithoutSale(lastSaleInMonth, todayIso) : null;

    if (!finalLastSale && sv) {
      finalLastSale = sv.last_sale_date;
      finalDays = sv.days_without_sale;
    }

    // Projeto visível em Vendas do Dia com 0 vendas no mês atual e fora da tabela Sem venda (ex.: sem leads)
    if (finalDays === null && monthlyConsultas === 0) {
      finalDays = curDay;
    }

    consolidatedByKey.set(pKey, {
      project_name: entry.project_name,
      last_sale_date: finalLastSale,
      days_without_sale: finalDays,
      monthly_consultas: monthlyConsultas,
      daily_series: dailySeries
    });
  }

  console.log(
    `📦 Consolidados ${consolidatedByKey.size} projetos visíveis em Vendas do Dia (${allDatesInMonth.length} dias registrados por projeto).`
  );

  // 4. Carrega contas do DashTF no Supabase e faz o match + limpeza de contas fora de Vendas do Dia
  const settingsRes = await sbFetch(
    '/rest/v1/account_settings?select=account_id,display_name,goals_project_name,last_sale_date,days_without_sale,monthly_consultas'
  );
  if (!settingsRes.ok) {
    throw new Error(`Erro ao ler account_settings: ${JSON.stringify(settingsRes.data)}`);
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

    // Fallback por prefixo antes de " - " (ex.: "Dr. Molino - Blefaro")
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
  let clearedCount = 0;
  let noSale3Plus = 0;
  let noSale7Plus = 0;
  let noSale14Plus = 0;
  const dailyRowsToUpsert = [];

  for (const row of settingsRows) {
    const match = findSalesMatch(row);

    if (!match) {
      // Conta não aparece na aba Vendas do Dia -> garante que não fique com resquício de /dashboard
      if (
        row.days_without_sale !== null ||
        row.last_sale_date !== null ||
        row.monthly_consultas !== null
      ) {
        const clearRes = await sbFetch(
          `/rest/v1/account_settings?account_id=eq.${encodeURIComponent(row.account_id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              last_sale_date: null,
              days_without_sale: null,
              monthly_consultas: null,
              sales_synced_at: nowIso
            })
          }
        );
        if (clearRes.ok) clearedCount++;
      }
      continue;
    }

    const patchRes = await sbFetch(
      `/rest/v1/account_settings?account_id=eq.${encodeURIComponent(row.account_id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          last_sale_date: match.last_sale_date || null,
          days_without_sale: match.days_without_sale,
          monthly_consultas: match.monthly_consultas,
          sales_synced_at: nowIso
        })
      }
    );

    if (patchRes.ok) {
      updatedCount++;
      if (typeof match.days_without_sale === 'number' && match.days_without_sale >= 3) noSale3Plus++;
      if (typeof match.days_without_sale === 'number' && match.days_without_sale >= 7) noSale7Plus++;
      if (typeof match.days_without_sale === 'number' && match.days_without_sale >= 14) noSale14Plus++;

      for (const d of match.daily_series) {
        dailyRowsToUpsert.push({
          account_id: row.account_id,
          goals_project_name: match.project_name,
          sale_date: d.sale_date,
          consultas: d.consultas,
          revenue: d.revenue,
          synced_at: nowIso
        });
      }
    } else {
      console.warn(`⚠️ Falha ao atualizar ${row.account_id} (${row.display_name}):`, patchRes.data);
    }
  }

  // 5. Persiste o histórico DIA A DIA (01 até hoje) na tabela public.goals_daily_sales em lotes de 200
  let dailySavedCount = 0;
  let dailyTableMissing = false;
  for (let i = 0; i < dailyRowsToUpsert.length; i += 200) {
    const chunk = dailyRowsToUpsert.slice(i, i + 200);
    const upRes = await sbFetch('/rest/v1/goals_daily_sales?on_conflict=account_id,sale_date', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(chunk)
    });
    if (upRes.ok) {
      dailySavedCount += chunk.length;
    } else {
      const errText = JSON.stringify(upRes.data);
      if (errText.includes('PGRST205') || errText.includes('goals_daily_sales')) {
        dailyTableMissing = true;
        console.warn(
          '⚠️ Tabela public.goals_daily_sales ainda não foi criada no Supabase; account_settings atualizado normalmente.'
        );
        break;
      } else {
        console.warn('⚠️ Aviso ao gravar lote em goals_daily_sales:', errText);
      }
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        source: 'vendas_do_dia_only',
        period_recorded: `${allDatesInMonth[0]}..${allDatesInMonth[allDatesInMonth.length - 1]}`,
        days_inspected: allDatesInMonth.length,
        vendas_do_dia_projects: consolidatedByKey.size,
        dashtf_accounts_updated: updatedCount,
        non_vendas_do_dia_cleared: clearedCount,
        daily_rows_saved: dailySavedCount,
        daily_table_missing: dailyTableMissing,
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
  console.error('❌ Falha na vistoria dia a dia de Vendas do Dia:', err);
  process.exit(1);
});
