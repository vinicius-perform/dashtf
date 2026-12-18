#!/usr/bin/env node
/**
 * Cruza os arquivos JSON extraídos do Goals (/trafego + /trafego/meta-ads "Com projeto")
 * e gera o payload pronto para `scripts/push-goals-sync.mjs`.
 *
 * Uso:
 *   node scripts/merge-goals-extraction.mjs <contas.json> <meta_part1.json> [meta_part2.json ...] --out <saida.json>
 */

import fs from 'node:fs';
import path from 'node:path';

// Overrides manuais confirmados quando o Goals ainda aponta para uma conta antiga/trocada
const PROJECT_ACCOUNT_OVERRIDES = {
  'dra. elaine vitvita': {
    account_id: '890828320283297',
    ad_account_name: 'CA02 - VITVITA - FAZENDO ACONTECER',
    bm_name: 'Clinica Vivita'
  }
};

function normalizeKey(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCard(card) {
  const buttons = Array.isArray(card.buttons) ? card.buttons : [];
  const rawText = String(card.raw_text || '');
  const lines = rawText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  const idMatch =
    (buttons[0] || '').match(/ID\s*(\d{8,})/i) || rawText.match(/ID\s*(\d{8,})/i);
  const accountId = idMatch ? idMatch[1] : '';
  const projectName = String(buttons[1] || lines[lines.length - 1] || '').trim();
  const adAccountName = lines[0] || '';

  let bmName = '';
  const line2 = lines[1] || '';
  const bmSplit = line2.split(/·\s*ID\s*\d+/i);
  if (bmSplit.length > 1 && !/^ID\s*\d+/i.test(line2)) {
    bmName = bmSplit[0].trim();
  }

  const statusLines = lines.slice(2, Math.max(2, lines.length - 1)).join(' ');
  const isClosed =
    /encerrada|encerramento pedido/i.test(statusLines) ||
    /^inativa$/i.test(adAccountName);

  return {
    account_id: accountId,
    project_name: projectName,
    ad_account_name: adAccountName,
    bm_name: bmName,
    status_hint: statusLines,
    is_closed: isClosed
  };
}

function parseBrlNumber(raw) {
  if (typeof raw === 'number') return raw > 0 ? parseFloat(raw.toFixed(2)) : null;
  const text = String(raw || '').replace(/\u00A0/g, ' ').trim();
  if (!text || text === '-' || text === '—') return null;
  const m = text.match(/([\d.,]+)/);
  if (!m) return null;
  const s = m[1];
  let norm = s;
  const lc = s.lastIndexOf(',');
  const ld = s.lastIndexOf('.');
  if (lc > -1 && ld > -1) {
    norm = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lc > -1) {
    const dec = s.length - lc - 1;
    norm = dec <= 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (ld > -1) {
    const dec = s.length - ld - 1;
    norm = dec <= 2 ? s : s.replace(/\./g, '');
  }
  const n = parseFloat(norm);
  return !isNaN(n) && n > 0 ? parseFloat(n.toFixed(2)) : null;
}

function main() {
  const args = process.argv.slice(2);
  let outPath = 'goals-sync-latest.json';
  let cplPath = null;
  const inputFiles = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) {
      outPath = args[++i];
    } else if (args[i] === '--cpl' && args[i + 1]) {
      cplPath = args[++i];
    } else {
      inputFiles.push(args[i]);
    }
  }

  const cplByProject = new Map();
  if (cplPath) {
    const cplRaw = JSON.parse(fs.readFileSync(path.resolve(cplPath), 'utf8'));
    const cplEntries =
      cplRaw?.value?.cpls ||
      cplRaw?.cpls ||
      cplRaw?.projects ||
      (Array.isArray(cplRaw) ? cplRaw : null);

    if (Array.isArray(cplEntries)) {
      for (const entry of cplEntries) {
        const pName = entry.project_name || entry.client_name || entry.name || '';
        const val = parseBrlNumber(entry.meta_cpl ?? entry.cpl ?? entry.cpl_meta);
        if (pName && val !== null) {
          cplByProject.set(normalizeKey(pName), val);
        }
      }
    } else if (cplRaw && typeof cplRaw === 'object') {
      const obj = cplRaw.value && typeof cplRaw.value === 'object' ? cplRaw.value : cplRaw;
      for (const [k, v] of Object.entries(obj)) {
        const val = parseBrlNumber(v);
        if (val !== null) {
          cplByProject.set(normalizeKey(k), val);
        }
      }
    }
  }

  if (inputFiles.length < 2) {
    console.error(
      'Uso: node scripts/merge-goals-extraction.mjs <contas.json> <meta1.json> [meta2.json...] [--out saida.json]'
    );
    process.exit(1);
  }

  const contasRaw = JSON.parse(fs.readFileSync(path.resolve(inputFiles[0]), 'utf8'));
  const allContas = contasRaw?.value?.contas || contasRaw?.contas || [];

  const metaCardsByProject = new Map();
  const seenAccountIds = new Set();

  for (const metaFile of inputFiles.slice(1)) {
    const raw = JSON.parse(fs.readFileSync(path.resolve(metaFile), 'utf8'));
    const pagesData = raw?.value?.pagesData || raw?.pagesData || [];
    for (const page of pagesData) {
      for (const card of page.cards || []) {
        const parsed = parseCard(card);
        if (!parsed.account_id || seenAccountIds.has(parsed.account_id)) continue;
        seenAccountIds.add(parsed.account_id);

        const pKey = normalizeKey(parsed.project_name);
        if (!metaCardsByProject.has(pKey)) {
          metaCardsByProject.set(pKey, []);
        }
        metaCardsByProject.get(pKey).push(parsed);
      }
    }
  }

  const googleSkipped = [];
  const noManagerSkipped = [];
  const closedSkipped = [];
  const unmatchedProjects = [];
  const matchedAccounts = [];

  for (const row of allContas) {
    const platform = normalizeKey(row.platform || 'meta');
    const clientName = String(row.client_name || '').trim();
    const managerName = String(row.manager_name || '').trim();

    if (platform !== 'meta') {
      googleSkipped.push(clientName);
      continue;
    }

    if (!managerName) {
      noManagerSkipped.push(`${clientName} (${row.status || 'off'})`);
      continue;
    }

    const pKey = normalizeKey(clientName);
    const manualOverride = PROJECT_ACCOUNT_OVERRIDES[pKey];
    let cards = manualOverride
      ? [
          {
            account_id: manualOverride.account_id,
            project_name: clientName,
            ad_account_name: manualOverride.ad_account_name,
            bm_name: manualOverride.bm_name,
            status_hint: '',
            is_closed: false
          }
        ]
      : metaCardsByProject.get(pKey) || [];

    // Fallback leve se houver pequena diferença de pontuação/hífen (ex.: "Dr. Molino - Abdominoplastia")
    if (cards.length === 0) {
      const basePrefix = pKey.split(' - ')[0].trim();
      for (const [k, list] of metaCardsByProject.entries()) {
        if (k.includes('(inativo)')) continue;
        if (k === basePrefix) {
          cards = list;
          break;
        }
      }
    }

    if (cards.length === 0) {
      unmatchedProjects.push(`${clientName} (${managerName})`);
      continue;
    }

    // Se houver contas ativas + alguma encerrada/INATIVA, mantém apenas as ativas
    const nonClosed = cards.filter(c => !c.is_closed);
    const chosen = nonClosed.length > 0 ? nonClosed : cards;
    if (nonClosed.length > 0 && nonClosed.length < cards.length) {
      cards
        .filter(c => c.is_closed)
        .forEach(c => closedSkipped.push(`${clientName} -> ${c.ad_account_name} (${c.account_id})`));
    }

    const projectMetaCpl =
      cplByProject.get(pKey) ??
      cplByProject.get(normalizeKey(clientName.split(' - ')[0])) ??
      null;

    for (const c of chosen) {
      const displayName =
        chosen.length > 1 && c.ad_account_name
          ? `${clientName} (${c.ad_account_name})`
          : clientName;

      matchedAccounts.push({
        account_id: c.account_id,
        client_name: displayName,
        manager_name: managerName,
        bm_name: c.bm_name || undefined,
        ad_account_name: c.ad_account_name || undefined,
        ...(projectMetaCpl !== null ? { meta_cpl: projectMetaCpl } : {})
      });
    }
  }

  // Deduplica por account_id caso múltiplos subprojetos (ex.: Dr. Molino - Blefaro/Abdominoplastia) compartilhem a mesma CA
  const dedupedById = new Map();
  for (const acc of matchedAccounts) {
    if (!dedupedById.has(acc.account_id)) {
      dedupedById.set(acc.account_id, acc);
    }
  }
  const finalAccounts = Array.from(dedupedById.values());

  const managersSummary = {};
  let withMetaCplCount = 0;
  for (const a of finalAccounts) {
    managersSummary[a.manager_name] = (managersSummary[a.manager_name] || 0) + 1;
    if (typeof a.meta_cpl === 'number' && a.meta_cpl > 0) withMetaCplCount++;
  }

  const output = {
    source: 'goals_agent',
    replace_portfolio: true,
    accounts: finalAccounts,
    unmatched_projects: unmatchedProjects,
    notes: `Sincronização Goals (${allContas.length} linhas em /trafego, ${seenAccountIds.size} contas Meta com projeto, ${withMetaCplCount} com Meta CPL)`
  };

  fs.writeFileSync(path.resolve(outPath), JSON.stringify(output, null, 2), 'utf8');

  console.log(
    JSON.stringify(
      {
        out_path: path.resolve(outPath),
        total_trafego_rows: allContas.length,
        total_meta_cards_read: seenAccountIds.size,
        google_rows_skipped: googleSkipped.length,
        meta_without_manager_skipped: noManagerSkipped,
        closed_backup_accounts_skipped: closedSkipped,
        final_unique_meta_accounts: finalAccounts.length,
        accounts_with_meta_cpl: withMetaCplCount,
        managers_summary: managersSummary,
        unmatched_projects: unmatchedProjects
      },
      null,
      2
    )
  );
}

main();
