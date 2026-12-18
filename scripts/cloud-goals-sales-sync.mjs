#!/usr/bin/env node
/**
 * Vistoria Diária em Nuvem — Goals (Vendas do Dia + Leads do Funil SDR) -> DashTF
 * Roda no GitHub Actions todos os dias às 00:01 e 12:59 (America/Sao_Paulo) + 1-clique no painel.
 *
 * O que faz:
 * 1. Faz login no Goals (https://goals.dottech.ai) usando GOALS_EMAIL / GOALS_PASSWORD.
 * 2. Acessa SOMENTE `Dashboard > Vendas do Dia` (`/vendas-do-dia`) para a métrica de Sem Venda:
 *    - Na sub-aba `Consultas → Por projeto`, percorre DIA A DIA do dia 1 do mês atual até hoje
 *      (respeitando "Quem aparece em consultas").
 *    - Na sub-aba `Consultas → Sem venda`, complementa a última data de venda de projetos com 0 vendas no mês.
 * 3. Coleta os Leads reais dia a dia (últimos 35 dias, incluindo Ontem) de TODOS os projetos comerciais
 *    com 100% de paridade com `Dashboard > Visão Geral > Funil de Vendas por SDR → TOTAL Leads`
 *    (`daily_metrics.leads` somado por `project_id` + `metric_date`, mantendo projetos somente-tráfego com `leads = null`).
 * 4. Persiste cada dia (`sale_date`, `consultas`, `revenue`, `leads`) em `public.goals_daily_sales`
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

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

function listIsoDates(startIso, endIso) {
  const out = [];
  const [sy, sm, sd] = startIso.split('-').map(Number);
  const [ey, em, ed] = endIso.split('-').map(Number);
  let cur = Date.UTC(sy, sm - 1, sd);
  const end = Date.UTC(ey, em - 1, ed);
  while (cur <= end) {
    out.push(new Date(cur).toISOString().slice(0, 10));
    cur += 86400000;
  }
  return out;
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

async function sbFetchAllPaginated(endpoint) {
  const all = [];
  const pageSize = 1000;
  let offset = 0;
  while (offset < 25000) {
    const res = await sbFetch(endpoint, {
      headers: { Range: `${offset}-${offset + pageSize - 1}` }
    });
    if (!res.ok) return { ok: false, status: res.status, data: res.data, rows: all };
    const batch = Array.isArray(res.data) ? res.data : [];
    all.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }
  return { ok: true, status: 200, rows: all };
}

/**
 * Consulta paginada ao backend Supabase autenticado do próprio Goals (usando sessão viva do Playwright).
 */
async function goalsRestFetchPaginated(goalsAuth, path) {
  const all = [];
  const pageSize = 1000;
  let offset = 0;
  while (offset < 40000) {
    const res = await fetch(`${goalsAuth.restBase}/${path}`, {
      headers: {
        apikey: goalsAuth.apikey,
        Authorization: goalsAuth.authorization,
        Range: `${offset}-${offset + pageSize - 1}`
      }
    });
    if (!res.ok) {
      const errTxt = await res.text();
      throw new Error(`Goals REST ${path} retornou ${res.status}: ${errTxt.slice(0, 200)}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch)) break;
    all.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

async function goalsRpcPost(goalsAuth, rpcName, payload) {
  const res = await fetch(`${goalsAuth.restBase}/rpc/${rpcName}`, {
    method: 'POST',
    headers: {
      apikey: goalsAuth.apikey,
      Authorization: goalsAuth.authorization,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errTxt = await res.text();
    throw new Error(`Goals RPC ${rpcName} retornou ${res.status}: ${errTxt.slice(0, 200)}`);
  }
  return res.json();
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
  const leadsSinceIso = addDaysIso(todayIso, -35);
  const allLeadDates = listIsoDates(leadsSinceIso, todayIso);
  console.log(
    `📅 Vistoria Goals — Vendas do Dia (01/${String(curMonth).padStart(2, '0')}..${String(curDay).padStart(2, '0')}/${String(curMonth).padStart(2, '0')}/${curYear}) + Leads Funil SDR (${leadsSinceIso}..${todayIso})...`
  );

  // Map<pKey, { project_name: string, daily: Map<YYYY-MM-DD, { consultas: number, revenue: number }> }>
  const projectHistory = new Map();
  // Map<pKey, { project_name, last_sale_date, days_without_sale, monthly_consultas }>
  const semVendaFallback = new Map();
  // Map<pKey, { project_name: string, dailyLeads: Map<YYYY-MM-DD, number>, totalLeads: number }>
  const leadsByProjectKey = new Map();
  let leadsFetchSucceeded = false;
  // Map<pKey, GoalsInvestmentSnapshotPayload>
  const investmentHealthByProjectKey = new Map();
  let investmentHealthFetchSucceeded = false;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo'
  });
  const page = await context.newPage();

  // Captura headers autenticados emitidos pela própria SPA do Goals ao consultar seu Supabase
  const goalsSbAuth = { restBase: null, apikey: null, authorization: null };
  page.on('request', req => {
    const reqUrl = req.url();
    if (reqUrl.includes('.supabase.co/rest/v1/')) {
      const headers = req.headers();
      const idx = reqUrl.indexOf('/rest/v1/');
      if (!goalsSbAuth.restBase && idx > 0) {
        goalsSbAuth.restBase = reqUrl.slice(0, idx + '/rest/v1'.length);
      }
      if (headers.apikey) goalsSbAuth.apikey = headers.apikey;
      if (headers.authorization && headers.authorization.toLowerCase().startsWith('bearer ')) {
        goalsSbAuth.authorization = headers.authorization;
      }
    }
  });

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

    // 2B. Coleta Leads reais dia a dia (últimos 35 dias) com 100% de paridade com Funil de Vendas por SDR (/dashboard)
    try {
      if (!goalsSbAuth.restBase || !goalsSbAuth.apikey || !goalsSbAuth.authorization) {
        console.log('📡 Acessando /dashboard para capturar sessão autenticada de Leads (Funil SDR)...');
        await page.goto(`${GOALS_BASE}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(3000);
      }

      if (goalsSbAuth.restBase && goalsSbAuth.apikey && goalsSbAuth.authorization) {
        const [goalsProjects, dailyMetricRows] = await Promise.all([
          goalsRestFetchPaginated(goalsSbAuth, 'projects?select=id,name&is_active=eq.true&order=name.asc'),
          goalsRestFetchPaginated(
            goalsSbAuth,
            `daily_metrics?select=project_id,metric_date,leads&metric_date=gte.${leadsSinceIso}&metric_date=lte.${todayIso}&order=metric_date.asc,project_id.asc`
          )
        ]);

        const projNameById = new Map();
        for (const p of goalsProjects) {
          if (p?.id && p?.name) projNameById.set(String(p.id), String(p.name).trim());
        }

        const tempAgg = new Map();
        for (const r of dailyMetricRows) {
          const pName = projNameById.get(String(r?.project_id || ''));
          const dateKey = r?.metric_date ? String(r.metric_date).slice(0, 10) : '';
          const leadsVal = Math.max(0, Math.round(Number(r?.leads) || 0));
          if (!pName || !dateKey) continue;
          const pKey = normalizeKey(pName);
          if (!tempAgg.has(pKey)) {
            tempAgg.set(pKey, { project_name: pName, dailyLeads: new Map(), totalLeads: 0 });
          }
          const entry = tempAgg.get(pKey);
          entry.dailyLeads.set(dateKey, (entry.dailyLeads.get(dateKey) || 0) + leadsVal);
          entry.totalLeads += leadsVal;
        }

        // Mantém apenas projetos com funil SDR ativo (totalLeads > 0 no período), preservando somente-tráfego com leads = null
        for (const [pKey, entry] of tempAgg.entries()) {
          if (entry.totalLeads > 0) {
            leadsByProjectKey.set(pKey, entry);
          }
        }
        leadsFetchSucceeded = true;
        console.log(
          `🎯 Leads do Funil SDR coletados: ${leadsByProjectKey.size} projetos comerciais (${dailyMetricRows.length} lançamentos diários entre ${leadsSinceIso} e ${todayIso}).`
        );

        // 2C. Coleta Saúde do Investimento (Este mês / MTD) para todos os projetos comerciais via RPCs oficiais do Goals
        try {
          const monthKey = `${curYear}-${String(curMonth).padStart(2, '0')}`;
          const monthStartIso = `${monthKey}-01`;
          const monthLabel = `${PT_SHORT_MONTHS[curMonth - 1] || String(curMonth).padStart(2, '0')}/${curYear}`;
          const daysInMonth = new Date(curYear, curMonth, 0).getDate();
          const okrRows = await goalsRestFetchPaginated(
            goalsSbAuth,
            `okrs?select=project_id,somente_trafego&month=eq.${monthKey}`
          );
          const trafficOnlyIds = new Set(
            okrRows.filter(r => r?.somente_trafego === true && r?.project_id).map(r => String(r.project_id))
          );

          const syncNowIso = new Date().toISOString();
          const activeList = goalsProjects.filter(p => p?.id && p?.name && !trafficOnlyIds.has(String(p.id)));
          const batchSize = 6;

          for (let i = 0; i < activeList.length; i += batchSize) {
            const slice = activeList.slice(i, i + batchSize);
            await Promise.all(
              slice.map(async proj => {
                try {
                  const pid = String(proj.id);
                  const pName = String(proj.name).trim();
                  const [mRes, gRes, rRes] = await Promise.all([
                    goalsRpcPost(goalsSbAuth, 'get_dashboard_metrics', {
                      p_start_date: monthStartIso,
                      p_end_date: todayIso,
                      p_project_ids: [pid],
                      p_seller_ids: null,
                      p_account_manager_ids: null,
                      p_project_types: null
                    }),
                    goalsRpcPost(goalsSbAuth, 'metas_dos_cards_do_dashboard', {
                      p_mes: monthKey,
                      p_project_ids: [pid],
                      p_account_manager_ids: null,
                      p_seller_id: null
                    }),
                    goalsRpcPost(goalsSbAuth, 'recebiveis_de_consultas', {
                      p_mes: monthKey,
                      p_project_ids: [pid],
                      p_seller_ids: null
                    })
                  ]);

                  const m = Array.isArray(mRes) ? mRes[0] || {} : mRes || {};
                  const g = Array.isArray(gRes) ? gRes[0] || {} : gRes || {};
                  const r = Array.isArray(rRes) ? rRes[0] || {} : rRes || {};

                  const invActual = Number(m.total_investment) || 0;
                  const invMeta = Number(g.investment_goal) || 0;
                  const consRev = Number(r.recebido ?? m.total_consultation_revenue) || 0;
                  const procRev = Number(m.total_procedure_revenue) || 0;
                  const totRev = parseFloat((consRev + procRev).toFixed(2));
                  const consMeta = Number(g.consultation_revenue_goal) || 0;
                  const consQtyActual = Number(m.total_consultation_sales) || 0;
                  const consQtyMeta = Number(g.consultation_sales_goal) || 0;
                  const procQtyActual = Number(m.total_procedure_sales) || 0;
                  const procQtyMeta = Number(g.procedure_sales_goal) || 0;
                  const recCurrent = Number(r.a_receber) || 0;
                  const recNext = Number(r.a_receber_proximo) || 0;
                  const totalSold = Number(r.total_vendido) || parseFloat((consRev + recCurrent + recNext).toFixed(2));
                  const daysWithData = Number(m.days_with_data) || 0;

                  const hasCommercial =
                    consMeta > 0 ||
                    consQtyMeta > 0 ||
                    procQtyMeta > 0 ||
                    totRev > 0 ||
                    totalSold > 0;
                  if (!hasCommercial) return;

                  // Paridade 100% com a fórmula de projeção do Goals (`30 / days_with_data`)
                  const projFactor = daysWithData > 0 ? 30 / daysWithData : 0;
                  const invProjected = parseFloat((invActual * projFactor).toFixed(2));
                  const consProjected = parseFloat((consRev * projFactor).toFixed(2));
                  const expectedToDate =
                    invMeta > 0
                      ? parseFloat(((invMeta / daysInMonth) * Math.max(0, curDay - 1)).toFixed(2))
                      : 0;
                  const roasActual =
                    invActual > 0 && totRev > 0 ? parseFloat((totRev / invActual).toFixed(2)) : 0;

                  investmentHealthByProjectKey.set(normalizeKey(pName), {
                    project_name: pName,
                    month_key: monthKey,
                    month_label: monthLabel,
                    investment_actual: parseFloat(invActual.toFixed(2)),
                    investment_meta: parseFloat(invMeta.toFixed(2)),
                    investment_projected: invProjected,
                    investment_expected_to_date: expectedToDate,
                    consultas_revenue: parseFloat(consRev.toFixed(2)),
                    consultas_meta: parseFloat(consMeta.toFixed(2)),
                    consultas_projected: consProjected,
                    consultas_receivable_current: parseFloat(recCurrent.toFixed(2)),
                    consultas_receivable_next: parseFloat(recNext.toFixed(2)),
                    consultas_total_sold: parseFloat(totalSold.toFixed(2)),
                    total_revenue: totRev,
                    roas_actual: roasActual,
                    roas_projected: roasActual,
                    cac_consulta_real:
                      consQtyActual > 0 && invActual > 0
                        ? parseFloat((invActual / consQtyActual).toFixed(2))
                        : null,
                    cac_consulta_okr:
                      consQtyMeta > 0 && invMeta > 0
                        ? parseFloat((invMeta / consQtyMeta).toFixed(2))
                        : null,
                    cac_procedimento_real:
                      procQtyActual > 0 && invActual > 0
                        ? parseFloat((invActual / procQtyActual).toFixed(2))
                        : null,
                    cac_procedimento_okr:
                      procQtyMeta > 0 && invMeta > 0
                        ? parseFloat((invMeta / procQtyMeta).toFixed(2))
                        : null,
                    consultas_qty_actual: consQtyActual,
                    consultas_qty_meta: consQtyMeta,
                    procedimentos_qty_actual: procQtyActual,
                    procedimentos_qty_meta: procQtyMeta,
                    mtd_leads_goals: Number(m.total_leads) || null,
                    synced_at: syncNowIso
                  });
                } catch {}
              })
            );
          }

          investmentHealthFetchSucceeded = investmentHealthByProjectKey.size > 0;
          console.log(
            `💹 Saúde do Investimento (MTD ${monthKey}) coletada via RPCs do Goals: ${investmentHealthByProjectKey.size} projetos comerciais.`
          );
        } catch (invErr) {
          console.warn(
            '⚠️ Aviso ao coletar Saúde do Investimento via RPCs do Goals:',
            invErr?.message || invErr
          );
        }
      } else {
        console.warn('⚠️ Não foi possível capturar credenciais da sessão do Goals para Leads; mantendo leads existentes.');
      }
    } catch (leadsErr) {
      console.warn('⚠️ Aviso ao coletar Leads do Funil SDR (vendas continuam salvas normalmente):', leadsErr?.message || leadsErr);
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

  function findMapMatch(row, targetMap) {
    const candidates = [
      row.goals_project_name,
      stripParenthetical(row.goals_project_name),
      row.display_name,
      stripParenthetical(row.display_name)
    ]
      .map(normalizeKey)
      .filter(Boolean);

    for (const key of candidates) {
      if (targetMap.has(key)) {
        return targetMap.get(key);
      }
    }

    // Fallback por prefixo antes de " - " (ex.: "Dr. Molino - Blefaro") apenas se exato não bateu
    for (const key of candidates) {
      const prefix = key.split(' - ')[0].trim();
      if (prefix.length >= 6 && targetMap.has(prefix)) {
        return targetMap.get(prefix);
      }
      for (const [k, val] of targetMap.entries()) {
        if (k.startsWith(`${key} - `) || key.startsWith(`${k} - `)) {
          return val;
        }
      }
    }
    return null;
  }

  // Lê registros existentes em goals_daily_sales nos últimos 35 dias para preservar consultas/revenue de meses anteriores e leads em caso de falha transitória
  const existingDailyRes = await sbFetchAllPaginated(
    `/rest/v1/goals_daily_sales?select=account_id,sale_date,consultas,revenue,leads&sale_date=gte.${leadsSinceIso}&sale_date=lte.${todayIso}`
  );
  const existingDailyMap = new Map();
  if (existingDailyRes.ok) {
    for (const r of existingDailyRes.rows) {
      if (!r?.account_id || !r?.sale_date) continue;
      existingDailyMap.set(`${r.account_id}::${String(r.sale_date).slice(0, 10)}`, {
        consultas: Number(r.consultas) || 0,
        revenue: Number(r.revenue) || 0,
        leads: r.leads !== null && r.leads !== undefined ? Number(r.leads) : null
      });
    }
  }

  const nowIso = new Date().toISOString();
  let updatedCount = 0;
  let clearedCount = 0;
  let noSale3Plus = 0;
  let noSale7Plus = 0;
  let noSale14Plus = 0;
  let leadsAccountsMatched = 0;
  let investmentHealthSavedCount = 0;
  let investmentHealthColumnMissing = false;
  const dailyRowsMap = new Map();

  for (const row of settingsRows) {
    const salesMatch = findMapMatch(row, consolidatedByKey);
    const leadsMatch = leadsFetchSucceeded ? findMapMatch(row, leadsByProjectKey) : null;
    const invHealthMatch = investmentHealthFetchSucceeded
      ? findMapMatch(row, investmentHealthByProjectKey)
      : null;

    if (!salesMatch) {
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
    } else {
      const patchRes = await sbFetch(
        `/rest/v1/account_settings?account_id=eq.${encodeURIComponent(row.account_id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            last_sale_date: salesMatch.last_sale_date || null,
            days_without_sale: salesMatch.days_without_sale,
            monthly_consultas: salesMatch.monthly_consultas,
            sales_synced_at: nowIso
          })
        }
      );

      if (patchRes.ok) {
        updatedCount++;
        if (typeof salesMatch.days_without_sale === 'number' && salesMatch.days_without_sale >= 3) noSale3Plus++;
        if (typeof salesMatch.days_without_sale === 'number' && salesMatch.days_without_sale >= 7) noSale7Plus++;
        if (typeof salesMatch.days_without_sale === 'number' && salesMatch.days_without_sale >= 14) noSale14Plus++;

        for (const d of salesMatch.daily_series) {
          const mapKey = `${row.account_id}::${d.sale_date}`;
          const prev = existingDailyMap.get(mapKey);
          dailyRowsMap.set(mapKey, {
            account_id: row.account_id,
            goals_project_name: salesMatch.project_name,
            sale_date: d.sale_date,
            consultas: d.consultas,
            revenue: d.revenue,
            leads: leadsFetchSucceeded ? null : prev?.leads ?? null,
            synced_at: nowIso
          });
        }
      } else {
        console.warn(`⚠️ Falha ao atualizar ${row.account_id} (${row.display_name}):`, patchRes.data);
      }
    }

    // Persiste Saúde do Investimento (MTD) na coluna `investment_health` (JSONB) se disponível no Supabase
    if (investmentHealthFetchSucceeded && !investmentHealthColumnMissing) {
      const payloadInv = invHealthMatch
        ? { account_id: row.account_id, ...invHealthMatch }
        : null;
      const invRes = await sbFetch(
        `/rest/v1/account_settings?account_id=eq.${encodeURIComponent(row.account_id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ investment_health: payloadInv })
        }
      );
      if (invRes.ok) {
        if (payloadInv) investmentHealthSavedCount++;
      } else {
        const errTxt = JSON.stringify(invRes.data || '');
        if (
          errTxt.includes('investment_health') &&
          (errTxt.includes('PGRST204') || errTxt.includes('42703') || errTxt.includes('column'))
        ) {
          investmentHealthColumnMissing = true;
          console.warn(
            '⚠️ Coluna `investment_health` (JSONB) ainda não existe em account_settings; crie via ALTER TABLE para persistir em nuvem.'
          );
        }
      }
    }

    // Mescla leads reais dia a dia (35 dias) de todos os projetos comerciais com Funil SDR
    if (leadsMatch) {
      leadsAccountsMatched++;
      for (const dateIso of allLeadDates) {
        const mapKey = `${row.account_id}::${dateIso}`;
        const leadsVal = leadsMatch.dailyLeads.get(dateIso) ?? 0;
        const existingInRun = dailyRowsMap.get(mapKey);
        if (existingInRun) {
          existingInRun.leads = leadsVal;
        } else {
          const prev = existingDailyMap.get(mapKey);
          dailyRowsMap.set(mapKey, {
            account_id: row.account_id,
            goals_project_name: leadsMatch.project_name,
            sale_date: dateIso,
            consultas: prev ? prev.consultas : 0,
            revenue: prev ? prev.revenue : 0,
            leads: leadsVal,
            synced_at: nowIso
          });
        }
      }
    }
  }

  const dailyRowsToUpsert = Array.from(dailyRowsMap.values());

  // 5. Persiste o histórico DIA A DIA (Vendas + Leads) em public.goals_daily_sales em lotes de 200
  let dailySavedCount = 0;
  let dailyTableMissing = false;
  let leadsColumnMissing = false;
  for (let i = 0; i < dailyRowsToUpsert.length; i += 200) {
    const chunk = dailyRowsToUpsert.slice(i, i + 200);
    const payloadChunk = leadsColumnMissing
      ? chunk.map(({ leads: _omit, ...rest }) => rest)
      : chunk;
    const upRes = await sbFetch('/rest/v1/goals_daily_sales?on_conflict=account_id,sale_date', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(payloadChunk)
    });
    if (upRes.ok) {
      dailySavedCount += payloadChunk.length;
    } else {
      const errText = JSON.stringify(upRes.data);
      if (!leadsColumnMissing && errText.includes('leads') && (errText.includes('PGRST204') || errText.includes('column'))) {
        leadsColumnMissing = true;
        console.warn('⚠️ Coluna `leads` não existe em goals_daily_sales; gravando apenas consultas/revenue.');
        const fallbackChunk = chunk.map(({ leads: _omit, ...rest }) => rest);
        const retryRes = await sbFetch('/rest/v1/goals_daily_sales?on_conflict=account_id,sale_date', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify(fallbackChunk)
        });
        if (retryRes.ok) dailySavedCount += fallbackChunk.length;
      } else if (errText.includes('PGRST205') || errText.includes('goals_daily_sales')) {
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
        source: 'vendas_do_dia_and_sdr_funnel_leads',
        sales_period_recorded: `${allDatesInMonth[0]}..${allDatesInMonth[allDatesInMonth.length - 1]}`,
        leads_period_recorded: `${leadsSinceIso}..${todayIso}`,
        days_inspected: allDatesInMonth.length,
        vendas_do_dia_projects: consolidatedByKey.size,
        dashtf_accounts_updated: updatedCount,
        non_vendas_do_dia_cleared: clearedCount,
        leads_projects_found: leadsByProjectKey.size,
        leads_accounts_matched: leadsAccountsMatched,
        investment_health_projects_found: investmentHealthByProjectKey.size,
        investment_health_accounts_saved: investmentHealthSavedCount,
        investment_health_column_missing: investmentHealthColumnMissing,
        daily_rows_saved: dailySavedCount,
        daily_table_missing: dailyTableMissing,
        leads_column_missing: leadsColumnMissing,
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
