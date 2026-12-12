#!/usr/bin/env node
/**
 * Robô Playwright em Nuvem (GitHub Actions / Headless) para sincronizar o Goals -> DashTF.
 * Não depende do computador do usuário ligado!
 *
 * Variáveis de ambiente obrigatórias:
 *   GOALS_EMAIL      - E-mail de login no Goals (guardado em GitHub Secrets)
 *   GOALS_PASSWORD   - Senha de login no Goals (guardado em GitHub Secrets)
 *
 * Variáveis opcionais:
 *   GOALS_URL        - Default: https://goals.dottech.ai
 *   SKIP_CPL         - Se "true", pula a extração de Meta CPL no /dashboard
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const GOALS_BASE = (process.env.GOALS_URL || 'https://goals.dottech.ai').replace(/\/+$/, '');
const GOALS_EMAIL = (process.env.GOALS_EMAIL || '').trim();
const GOALS_PASSWORD = (process.env.GOALS_PASSWORD || '').trim();
const SKIP_CPL = process.env.SKIP_CPL === 'true';

const TMP_DIR = path.resolve('.tmp-goals-sync');

function parseCpl(raw) {
  if (!raw) return null;
  const cleaned = String(raw).replace(/\u00A0/g, ' ').trim();
  if (!cleaned || cleaned === '-' || cleaned === '—') return null;
  const m = cleaned.match(/R\$\s*([\d.,]+)/i) || cleaned.match(/([\d.,]+)/);
  if (!m) return null;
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
  return !isNaN(val) && val > 0 ? parseFloat(val.toFixed(2)) : null;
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

async function extractTrafegoContas(page) {
  console.log('📋 [1/3] Extraindo Gestores de Tráfego > Contas (/trafego)...');
  await page.goto(`${GOALS_BASE}/trafego`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(1500);

  // Garante que está em "Todos os gestores" caso algum filtro esteja ativo
  const managerTrigger = page
    .locator('main button, main [role="combobox"]')
    .filter({ hasText: /gestor|Vinicius|Jhonattan|Maisa|Wilhian/i })
    .first();
  if ((await managerTrigger.count()) > 0) {
    const label = (await managerTrigger.innerText()).trim();
    if (!/todos os gestores/i.test(label)) {
      await managerTrigger.click();
      const allOpt = page.getByText('Todos os gestores', { exact: true }).first();
      if ((await allOpt.count()) > 0) {
        await allOpt.click();
        await page.waitForTimeout(1000);
      } else {
        await page.keyboard.press('Escape');
      }
    }
  }

  const col1 = await page.locator('table tbody tr td:nth-child(1)').allInnerTexts();
  const col2Full = await page.locator('table tbody tr td:nth-child(2)').allInnerTexts();
  const col2Btn = await page.locator('table tbody tr td:nth-child(2) button').allInnerTexts();
  const col3 = await page.locator('table tbody tr td:nth-child(3)').allInnerTexts();
  const col4 = await page.locator('table tbody tr td:nth-child(4)').allInnerTexts();

  const contas = [];
  for (let i = 0; i < col2Full.length; i++) {
    const clientName = (col2Btn[i] || '').trim();
    const full2 = (col2Full[i] || '').trim();
    let managerName = '';
    if (clientName && full2.startsWith(clientName)) {
      managerName = full2.slice(clientName.length).trim();
    } else {
      const parts = full2.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      managerName = parts.length > 1 ? parts[parts.length - 1] : '';
    }
    contas.push({
      idx: (col1[i] || String(i + 1)).trim(),
      client_name: clientName || full2.split(/\r?\n/)[0]?.trim() || '',
      manager_name: managerName,
      platform: (col3[i] || '').trim(),
      status: (col4[i] || '').trim()
    });
  }

  console.log(`✅ Extraídas ${contas.length} linhas de /trafego.`);
  return { value: { contas, counts: { total_rows: contas.length } } };
}

async function extractMetaAdsComProjeto(page) {
  console.log('🔗 [2/3] Extraindo Gestores de Tráfego > Contas do Meta Ads (Com projeto)...');
  await page.goto(`${GOALS_BASE}/trafego/meta-ads`, {
    waitUntil: 'domcontentloaded',
    timeout: 45000
  });

  const comProjetoTab = page.getByRole('tab', { name: /Com projeto/i }).first();
  await comProjetoTab.waitFor({ state: 'visible', timeout: 30000 });
  await comProjetoTab.click();
  await page.waitForTimeout(1000);

  const panel = page.getByRole('tabpanel').first();
  const pagesData = [];
  let pageNum = 1;
  let lastRange = '';

  while (pageNum <= 40) {
    const cardsLoc = panel.locator('> div').first().locator('> div').first().locator('> div');
    const count = await cardsLoc.count();
    const cardTexts = await cardsLoc.allInnerTexts();
    const fullText = await panel.innerText();
    const rangeMatch = fullText.match(/(\d+\s*[–-]\s*\d+\s+de\s+\d+)/);
    const currentRange = rangeMatch ? rangeMatch[1] : `page-${pageNum}`;

    if (currentRange === lastRange && pageNum > 1) {
      break;
    }
    lastRange = currentRange;

    const cards = [];
    for (let i = 0; i < count; i++) {
      const btns = await cardsLoc.nth(i).locator('button').allInnerTexts();
      cards.push({
        raw_text: cardTexts[i],
        buttons: btns.map(b => b.trim()).filter(Boolean)
      });
    }

    pagesData.push({ page: pageNum, range: currentRange, count, cards });

    // Verifica se já chegou na última página (ex.: "121–128 de 128")
    const endMatch = currentRange.match(/\d+\s*[–-]\s*(\d+)\s+de\s+(\d+)/);
    if (endMatch && parseInt(endMatch[1], 10) >= parseInt(endMatch[2], 10)) {
      break;
    }

    const nextBtn = panel.locator('button').last();
    const isDisabled = await nextBtn.isDisabled().catch(() => true);
    if (isDisabled) break;

    await nextBtn.click();
    await page.waitForTimeout(450);
    pageNum++;
  }

  const totalCards = pagesData.reduce((s, p) => s + p.cards.length, 0);
  console.log(`✅ Extraídos ${totalCards} cards de Meta Ads ("Com projeto") em ${pagesData.length} páginas.`);
  return { value: { pagesData, pages_extracted: pagesData.length } };
}

async function extractDashboardMetaCpls(page) {
  console.log('🎯 [3/3] Extraindo Metas de CPL em Dashboard > Visão Geral (/dashboard)...');
  await page.goto(`${GOALS_BASE}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 45000 });

  const projBtnSelector = () =>
    page
      .locator('main button')
      .filter({ hasText: /^(\d+ projetos?|Todos os projetos)$/ })
      .first();

  await projBtnSelector().waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(1200);

  // 1. Abre dropdown para listar todos os projetos disponíveis
  await projBtnSelector().click();
  const dialog = page.getByRole('dialog').last();
  await dialog.waitFor({ state: 'visible', timeout: 10000 });

  const optionTexts = await dialog.locator('button, label, [role="option"], div[class*="cursor-pointer"]').allInnerTexts();
  const projectSet = new Set();
  for (const raw of optionTexts) {
    const clean = raw.trim();
    if (!clean) continue;
    if (/^todos os projetos$/i.test(clean)) continue;
    if (clean.includes('\n')) continue;
    if (clean.length < 2 || clean.length > 90) continue;
    projectSet.add(clean);
  }

  // Fallback seguro: lê diretamente os spans/labels ao lado de checkboxes
  if (projectSet.size < 5) {
    const checkboxes = dialog.locator('input[type="checkbox"], [role="checkbox"]');
    const cbCount = await checkboxes.count();
    for (let i = 0; i < cbCount; i++) {
      const parentText = (await checkboxes.nth(i).locator('..').innerText()).trim();
      if (parentText && !/^todos os projetos$/i.test(parentText)) {
        projectSet.add(parentText);
      }
    }
  }

  // Garante que "Todos os projetos" comece desmarcado antes do loop individual
  const todosEl = dialog.getByText('Todos os projetos', { exact: true }).first();
  const currentBtnLabel = await projBtnSelector().innerText().catch(() => '');
  if (/todos os projetos/i.test(currentBtnLabel) && (await todosEl.count()) > 0) {
    await todosEl.click();
    await page.waitForTimeout(250);
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  const projectNames = Array.from(projectSet).sort((a, b) => a.localeCompare(b));
  console.log(`🔎 Encontrados ${projectNames.length} projetos comerciais no seletor do Dashboard.`);

  const diaCard = page.getByRole('heading', { name: 'Dia a dia da operação' }).locator('../..');
  const filtrarBtn = page.getByRole('button', { name: 'Filtrar', exact: true });

  const cpls = [];
  let prevName = null;

  for (let i = 0; i < projectNames.length; i++) {
    const name = projectNames[i];
    try {
      await projBtnSelector().click();
      const dlg = page.getByRole('dialog').last();
      await dlg.waitFor({ state: 'visible', timeout: 8000 });
      const search = dlg.locator('input').first();

      if (prevName) {
        await search.fill(prevName);
        await page.waitForTimeout(120);
        const prevItem = dlg.getByText(prevName, { exact: true }).first();
        if ((await prevItem.count()) > 0) {
          await prevItem.click();
          await page.waitForTimeout(100);
        }
      }

      await search.fill(name);
      await page.waitForTimeout(120);
      const curItem = dlg.getByText(name, { exact: true }).first();
      if ((await curItem.count()) === 0) {
        await page.keyboard.press('Escape');
        continue;
      }
      await curItem.click();
      await page.waitForTimeout(100);
      await page.keyboard.press('Escape');

      const hadPrevDia = prevName ? (await diaCard.filter({ hasText: prevName }).count()) > 0 : false;
      await filtrarBtn.click();

      if (hadPrevDia && prevName) {
        await diaCard
          .filter({ hasText: prevName })
          .waitFor({ state: 'detached', timeout: 8000 })
          .catch(() => {});
      }
      await diaCard
        .filter({ hasText: name })
        .waitFor({ state: 'visible', timeout: 8000 })
        .catch(() => {});
      await page.waitForTimeout(250);

      const metaRow = page.locator('table tr').filter({ hasText: 'META MENSAL' }).first();
      let metaCplRaw = null;
      let metaCpl = null;

      if ((await metaRow.count()) > 0) {
        const allCells = await metaRow.locator('th, td').allInnerTexts();
        if (allCells.length >= 2) {
          metaCplRaw = allCells[allCells.length - 2].replace(/\s+/g, ' ').trim();
          metaCpl = parseCpl(metaCplRaw);
        }
      }

      cpls.push({ project_name: name, meta_cpl_raw: metaCplRaw, meta_cpl: metaCpl });
      prevName = name;

      if ((i + 1) % 10 === 0 || i === projectNames.length - 1) {
        console.log(`   ... progresso CPL: ${i + 1}/${projectNames.length}`);
      }
    } catch (err) {
      console.warn(`⚠️ Aviso ao ler Meta CPL de "${name}":`, err.message);
      await page.keyboard.press('Escape').catch(() => {});
    }
  }

  const withCplCount = cpls.filter(c => c.meta_cpl !== null).length;
  console.log(`✅ Extraídas ${withCplCount}/${cpls.length} Metas de CPL.`);
  return { value: { total_projects: cpls.length, with_cpl_count: withCplCount, cpls } };
}

async function main() {
  if (!GOALS_EMAIL || !GOALS_PASSWORD) {
    console.error('❌ Defina os secrets GOALS_EMAIL e GOALS_PASSWORD antes de executar.');
    process.exit(1);
  }

  fs.mkdirSync(TMP_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo'
  });
  const page = await context.newPage();

  try {
    await loginToGoals(page);

    const contasData = await extractTrafegoContas(page);
    const contasFile = path.join(TMP_DIR, 'contas.json');
    fs.writeFileSync(contasFile, JSON.stringify(contasData, null, 2), 'utf8');

    const metaAdsData = await extractMetaAdsComProjeto(page);
    const metaAdsFile = path.join(TMP_DIR, 'meta-ads.json');
    fs.writeFileSync(metaAdsFile, JSON.stringify(metaAdsData, null, 2), 'utf8');

    const mergeArgs = [
      path.resolve('scripts/merge-goals-extraction.mjs'),
      contasFile,
      metaAdsFile
    ];

    if (!SKIP_CPL) {
      const cplData = await extractDashboardMetaCpls(page);
      const cplFile = path.join(TMP_DIR, 'cpls.json');
      fs.writeFileSync(cplFile, JSON.stringify(cplData, null, 2), 'utf8');
      mergeArgs.push('--cpl', cplFile);
    }

    const mergedOut = path.join(TMP_DIR, 'goals-sync-latest.json');
    mergeArgs.push('--out', mergedOut);

    console.log('🔀 Cruzando contas, gestores, IDs Meta e Metas de CPL...');
    execFileSync(process.execPath, mergeArgs, { stdio: 'inherit' });

    console.log('🚀 Enviando sincronização para o Supabase do DashTF...');
    execFileSync(
      process.execPath,
      [path.resolve('scripts/push-goals-sync.mjs'), mergedOut],
      { stdio: 'inherit' }
    );

    console.log('🎉 Sincronização Goals -> DashTF em nuvem finalizada com sucesso!');
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error('❌ Falha na sincronização em nuvem do Goals:', err);
  process.exit(1);
});
