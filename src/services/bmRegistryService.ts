import { supabase } from '../lib/supabase';
import { BmConnection } from '../types/meta';
import { normalizeAccountId } from './metaDataEngine';

const BM_REGISTRY_STORAGE_KEY = 'dashtf_bm_connections_v1';

function readLocalBms(): BmConnection[] {
  try {
    const raw = localStorage.getItem(BM_REGISTRY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalBms(list: BmConnection[]): void {
  try {
    localStorage.setItem(BM_REGISTRY_STORAGE_KEY, JSON.stringify(list));
  } catch (err) {
    console.warn('Falha ao salvar registro local de BMs:', err);
  }
}

export function cleanBmId(rawId: string): string {
  return (rawId || '').replace(/\D/g, '').trim();
}

/**
 * Leitura síncrona imediata das BMs cadastradas no navegador.
 */
export function getBmConnectionsSync(): BmConnection[] {
  return readLocalBms();
}

/**
 * Carrega todas as conexões de BMs adicionais cadastradas (Supabase + fallback localStorage).
 */
export async function fetchBmConnections(): Promise<BmConnection[]> {
  const localList = readLocalBms();

  try {
    const { data, error } = await supabase
      .from('meta_bm_connections')
      .select('id, bm_id, bm_name, access_token, is_active, created_at, updated_at')
      .order('bm_name', { ascending: true });

    if (error) {
      console.warn('Supabase meta_bm_connections indisponível (usando cache local):', error.message);
      return localList;
    }

    if (Array.isArray(data)) {
      const mergedMap = new Map<string, BmConnection>();
      localList.forEach(item => {
        const id = cleanBmId(item.bm_id);
        if (id) mergedMap.set(id, { ...item, bm_id: id });
      });
      data.forEach((row: any) => {
        const id = cleanBmId(row.bm_id);
        if (!id) return;
        mergedMap.set(id, {
          id: row.id || `bm_${id}`,
          bm_id: id,
          bm_name: row.bm_name || `BM ${id}`,
          access_token: row.access_token || undefined,
          is_active: row.is_active !== false,
          created_at: row.created_at,
          updated_at: row.updated_at
        });
      });

      const merged = Array.from(mergedMap.values());
      writeLocalBms(merged);
      return merged;
    }
  } catch (err: any) {
    console.warn('Exceção ao carregar meta_bm_connections:', err?.message || err);
  }

  return localList;
}

/**
 * Cadastra ou atualiza uma Business Manager extra (com token próprio opcional).
 */
export async function upsertBmConnection(input: {
  bm_id: string;
  bm_name: string;
  access_token?: string;
  is_active?: boolean;
}): Promise<BmConnection> {
  const bmId = cleanBmId(input.bm_id);
  if (!bmId) {
    throw new Error('Informe um ID numérico válido para a Business Manager.');
  }

  const now = new Date().toISOString();
  const list = readLocalBms();
  const existingIdx = list.findIndex(b => cleanBmId(b.bm_id) === bmId);

  const record: BmConnection = {
    id: existingIdx >= 0 ? list[existingIdx].id : `bm_${bmId}`,
    bm_id: bmId,
    bm_name: (input.bm_name || '').trim() || `BM ${bmId}`,
    access_token: input.access_token?.trim() || undefined,
    is_active: input.is_active ?? true,
    created_at: existingIdx >= 0 ? list[existingIdx].created_at : now,
    updated_at: now
  };

  if (existingIdx >= 0) {
    list[existingIdx] = record;
  } else {
    list.push(record);
  }
  writeLocalBms(list);

  try {
    const { error } = await supabase.from('meta_bm_connections').upsert(
      {
        bm_id: record.bm_id,
        bm_name: record.bm_name,
        access_token: record.access_token ?? null,
        is_active: record.is_active,
        updated_at: now
      },
      { onConflict: 'bm_id' }
    );

    if (error) {
      console.warn('Aviso ao persistir BM no Supabase (mantida no cache local):', error.message);
    }
  } catch (err: any) {
    console.warn('Erro de rede ao salvar BM no Supabase:', err?.message || err);
  }

  return record;
}

/**
 * Remove uma BM extra cadastrada.
 */
export async function deleteBmConnection(bmId: string): Promise<boolean> {
  const cleanId = cleanBmId(bmId);
  if (!cleanId) return false;

  const list = readLocalBms();
  const filtered = list.filter(b => cleanBmId(b.bm_id) !== cleanId);
  writeLocalBms(filtered);

  try {
    const { error } = await supabase
      .from('meta_bm_connections')
      .delete()
      .eq('bm_id', cleanId);

    if (error) {
      console.warn('Aviso ao remover BM no Supabase:', error.message);
    }
  } catch {}

  return true;
}

/**
 * Resolve qual Token de Acesso da Meta deve ser usado para consultar uma conta específica
 * considerando BMs extras com tokens próprios e o token principal da operação.
 */
export function resolveTokenForAccount(
  acc: { id?: string; business_id?: string; token_source_bm_id?: string },
  mainToken: string,
  extraBms: BmConnection[] = [],
  accountTokenMap?: Record<string, string>
): string {
  const normId = acc.id ? normalizeAccountId(acc.id) : '';
  if (normId && accountTokenMap && accountTokenMap[normId]) {
    return accountTokenMap[normId];
  }

  const targetBmId = cleanBmId(acc.token_source_bm_id || acc.business_id || '');
  if (targetBmId) {
    const matchedBm = extraBms.find(
      b => b.is_active && cleanBmId(b.bm_id) === targetBmId && b.access_token && b.access_token.trim().length >= 10
    );
    if (matchedBm?.access_token) {
      return matchedBm.access_token.trim();
    }
  }

  return (mainToken || '').trim();
}
