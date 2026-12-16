import {
  DetectedPaymentMethod,
  MetaConfig,
  MetaFundingSourceDetails
} from '../types/meta';

export const ADMIN_META_TOKEN =
  'EAAUCHCxqlm4BSXktFRiKzq7w1aa9ZC8iZApYGfhQNAdvWAdI48pJ7NWdN9xHHb9C38XuKd6qZBEN74fjlZBqRJE3vd7VPGtUXSMAAoLfVaT3R6DiehWmRuZCRcjefmDslZBfWOZB9uuMrHxWHqe99dMWsIn1zRVOLlAx8mJ6B2YUfoSsCfNL85EpZBZBMLWZBqrwZDZD';
export const GRAPH_API_BASE = 'https://graph.facebook.com/v19.0';
export const DEFAULT_API_VERSION = 'v19.0';

export function normalizeAccountId(id: string): string {
  if (!id) return '';
  return id.trim().replace(/^act_/, '');
}

export function toActAccountId(id: string): string {
  if (!id) return '';
  const clean = normalizeAccountId(id);
  return `act_${clean}`;
}

export function getSavedMetaConfig(): MetaConfig {
  return {
    accessToken: '',
    businessManagerId: '1098475893049001',
    businessManagerName: 'FazendoAcontecer',
    selectedAccountId: '1115861513053539',
    accountName: 'CA02 - FA',
    currency: 'BRL',
    isConnected: false,
    lastSyncedAt: new Date().toISOString(),
    lastValidationAt: new Date().toISOString(),
    apiVersion: DEFAULT_API_VERSION
  };
}

export function saveMetaConfig(_config: MetaConfig): void {
  // Token state persistence is managed in Supabase user_integrations table.
}

export function buildDateParams(dateRange?: any): Record<string, string> {
  const params: Record<string, string> = {};

  let since = dateRange?.startDate;
  let until = dateRange?.endDate;

  if (!since || !until) {
    const todayStr = new Date().toISOString().split('T')[0];
    since = todayStr;
    until = todayStr;
  }

  params.time_range = JSON.stringify({ since, until });
  return params;
}

/**
 * Extrai saldo disponível numérico de funding_source_details.display_string
 * (ex.: "Valor disponível (R$ 1.234,56)", "Available balance (R$450.00)", "Saldo: R$ 890,50").
 * Retorna null se a string não indicar saldo pré-pago disponível (evita capturar finais de cartão).
 */
export function parseAvailableBalanceFromDisplayString(
  displayString?: string | null,
  allowWithoutBalanceHint = false
): number | null {
  if (!displayString || typeof displayString !== 'string') return null;
  const text = displayString.replace(/\u00A0/g, ' ').trim();
  if (!text) return null;

  const hasBalanceHint =
    /dispon[ií]vel|available|saldo|balance|fundos|prepaid|pr[ée]-pago|restante|pix|boleto|payu|pagseguro|mercado pago/i.test(
      text
    );
  if (!allowWithoutBalanceHint && !hasBalanceHint) return null;

  const match =
    text.match(/(?:R\$|US\$|\$|BRL|USD)\s*([\d.,]+)/i) ||
    text.match(/\(\s*(?:R\$|US\$|\$)?\s*([\d.,]+)\s*(?:BRL|USD)?\s*\)/i) ||
    text.match(/([\d.,]+)\s*(?:BRL|USD)/i) ||
    (hasBalanceHint
      ? text.match(/(?:saldo|dispon[ií]vel|available|balance|restante)\s*[:\-]?\s*([\d.,]+)/i)
      : null);

  if (!match || !match[1]) return null;
  const rawNum = match[1].trim();

  let normalized = rawNum;
  const lastComma = rawNum.lastIndexOf(',');
  const lastDot = rawNum.lastIndexOf('.');

  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      normalized = rawNum.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = rawNum.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    const decimals = rawNum.length - lastComma - 1;
    normalized = decimals === 1 || decimals === 2 ? rawNum.replace(',', '.') : rawNum.replace(/,/g, '');
  } else if (lastDot > -1) {
    const decimals = rawNum.length - lastDot - 1;
    normalized = decimals === 1 || decimals === 2 ? rawNum : rawNum.replace(/\./g, '');
  }

  const parsed = parseFloat(normalized);
  return !isNaN(parsed) && parsed >= 0 ? parseFloat(parsed.toFixed(2)) : null;
}

/**
 * Detecta automaticamente a forma de pagamento da conta na Meta Graph API:
 * Pós-pago (Cartão de Crédito / PayPal / Fatura) vs. Pré-pago (PIX / Boleto / Fundos Pré-pagos).
 */
export function detectPaymentMethod(rawAccount: {
  is_prepay_account?: boolean | null;
  funding_source?: string | null;
  funding_source_details?: MetaFundingSourceDetails | null;
}): {
  detected_payment_method: DetectedPaymentMethod;
  is_prepay_account: boolean;
  is_hybrid_payment: boolean;
  payment_label: string;
  meta_available_balance: number | null;
} {
  const details = rawAccount?.funding_source_details || undefined;
  const display = (details?.display_string || '').replace(/\u00A0/g, ' ').trim();
  const type = typeof details?.type === 'number' ? details.type : undefined;

  const hasPrepayKeywords =
    /pr[ée]-pago|prepay|prepaid|boleto|pix|saldo|valor dispon[ií]vel|available balance|manual|fundos|payu|pagseguro|mercado pago/i.test(
      display
    );
  const hasCardKeywords =
    /visa|mastercard|master\s*card|amex|american express|elo|hipercard|discover|diners|cart[ãa]o|card|cr[ée]dito|credit|paypal|fatura|invoice|credit line|linha de cr[ée]dito|d[ée]bito autom[áa]tico/i.test(
      display
    );

  if (type === 20 || type === 15 || type === 21 || (hasPrepayKeywords && !hasCardKeywords)) {
    const metaAvailableBalance = parseAvailableBalanceFromDisplayString(
      display,
      type === 20 || type === 15 || type === 21
    );

    if (rawAccount?.is_prepay_account === false) {
      if (metaAvailableBalance !== null && metaAvailableBalance > 0) {
        return {
          detected_payment_method: 'PREPAY',
          is_prepay_account: true,
          is_hybrid_payment: true,
          payment_label: 'Híbrido (Saldo + Cartão)',
          meta_available_balance: metaAvailableBalance
        };
      }
      return {
        detected_payment_method: 'POSTPAY',
        is_prepay_account: false,
        is_hybrid_payment: false,
        payment_label: 'Pós-pago (Cartão)',
        meta_available_balance: null
      };
    }

    let label = 'Pré-pago (PIX / Boleto)';
    if (/pix/i.test(display) && /boleto/i.test(display)) {
      label = 'Pré-pago (PIX / Boleto)';
    } else if (/pix/i.test(display) || type === 21) {
      label = 'Pré-pago (PIX)';
    } else if (/boleto/i.test(display)) {
      label = 'Pré-pago (Boleto)';
    } else if (/saldo|dispon[ií]vel|available balance|fundos/i.test(display) || type === 20) {
      label = 'Pré-pago (Saldo)';
    }

    return {
      detected_payment_method: 'PREPAY',
      is_prepay_account: true,
      is_hybrid_payment: false,
      payment_label: label,
      meta_available_balance: metaAvailableBalance
    };
  }

  if (
    type === 1 ||
    type === 4 ||
    type === 6 ||
    type === 12 ||
    type === 13 ||
    type === 17 ||
    hasCardKeywords
  ) {
    let label = 'Pós-pago (Cartão)';
    if (/paypal/i.test(display) || type === 12 || type === 13) {
      label = 'Pós-pago (PayPal)';
    } else if (
      /linha de cr[ée]dito|credit line|fatura|invoice/i.test(display) ||
      type === 4 ||
      type === 6
    ) {
      label = 'Pós-pago (Fatura)';
    } else if (type === 17 || /d[ée]bito autom[áa]tico|direct debit/i.test(display)) {
      label = 'Pós-pago (Débito)';
    } else {
      const brandMatch = display.match(/(Visa|Mastercard|Master\s*Card|Amex|American Express|Elo|Hipercard)/i);
      const last4Match = display.match(/(\d{4})\b/);
      if (brandMatch && last4Match) {
        label = `Cartão ${brandMatch[1]} ••${last4Match[1]}`;
      } else if (brandMatch) {
        label = `Cartão ${brandMatch[1]}`;
      } else if (last4Match) {
        label = `Cartão ••${last4Match[1]}`;
      }
    }

    return {
      detected_payment_method: 'POSTPAY',
      is_prepay_account: false,
      is_hybrid_payment: false,
      payment_label: label,
      meta_available_balance: null
    };
  }

  if (rawAccount?.is_prepay_account === true) {
    return {
      detected_payment_method: 'PREPAY',
      is_prepay_account: true,
      is_hybrid_payment: false,
      payment_label: 'Pré-pago (PIX / Boleto)',
      meta_available_balance: null
    };
  }

  if (rawAccount?.is_prepay_account === false) {
    return {
      detected_payment_method: 'POSTPAY',
      is_prepay_account: false,
      is_hybrid_payment: false,
      payment_label: 'Pós-pago (Cartão)',
      meta_available_balance: null
    };
  }

  return {
    detected_payment_method: 'UNKNOWN',
    is_prepay_account: false,
    is_hybrid_payment: false,
    payment_label: 'Não identificado',
    meta_available_balance: null
  };
}

export function getAccountStatusInfo(
  accountStatus?: number,
  disableReason?: number
): { label: string; severity: 'OK' | 'ATENCAO' | 'CRITICO'; disableReasonLabel?: string } {
  const disableReasonMap: Record<number, string> = {
    1: 'Violação de políticas da Meta',
    2: 'Restrição de segurança / IP',
    3: 'Pagamento recusado / risco financeiro',
    4: 'Conta em revisão / carência',
    5: 'Conta encerrada por inatividade',
    6: 'Revisão comercial pendente',
    7: 'Limite de segurança atingido',
    8: 'Conta pessoal restrita'
  };

  const disableReasonLabel =
    disableReason && disableReason > 0 ? disableReasonMap[disableReason] || `Motivo #${disableReason}` : undefined;

  switch (accountStatus) {
    case 1:
      return { label: 'Ativa', severity: 'OK', disableReasonLabel };
    case 2:
      return { label: 'Desativada', severity: 'CRITICO', disableReasonLabel };
    case 3:
      return { label: 'Pagamento pendente', severity: 'CRITICO', disableReasonLabel };
    case 7:
      return { label: 'Em revisão de risco', severity: 'ATENCAO', disableReasonLabel };
    case 8:
      return { label: 'Liquidação pendente', severity: 'ATENCAO', disableReasonLabel };
    case 9:
      return { label: 'Em carência', severity: 'ATENCAO', disableReasonLabel };
    case 100:
      return { label: 'Encerramento pendente', severity: 'CRITICO', disableReasonLabel };
    case 101:
      return { label: 'Encerrada', severity: 'CRITICO', disableReasonLabel };
    case 201:
      return { label: 'Ativa (restrita)', severity: 'ATENCAO', disableReasonLabel };
    case 202:
      return { label: 'Desativada temporariamente', severity: 'CRITICO', disableReasonLabel };
    default:
      return { label: accountStatus ? `Status ${accountStatus}` : 'Desconhecido', severity: 'ATENCAO', disableReasonLabel };
  }
}

export interface MetaHttpError extends Error {
  response?: {
    status: number;
    data: any;
  };
  code?: string;
}

/**
 * Cliente HTTP leve (nativo fetch + AbortController, zero axios) para chamadas GET à Meta Graph API.
 */
export async function metaFetchJson(
  url: string,
  params: Record<string, any> = {},
  timeoutMs = 12000
): Promise<any> {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null) {
      qs.set(k, typeof v === 'string' ? v : String(v));
    }
  });
  const fullUrl = qs.toString() ? `${url}${url.includes('?') ? '&' : '?'}${qs.toString()}` : url;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(fullUrl, {
      method: 'GET',
      signal: controller.signal
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: { message: text } };
    }

    if (!res.ok) {
      const err: MetaHttpError = new Error(
        data?.error?.message || `HTTP ${res.status} ao consultar Meta Graph API`
      );
      err.response = { status: res.status, data };
      throw err;
    }
    return data;
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      const timeoutErr: MetaHttpError = new Error('Tempo limite excedido ao consultar a Meta Graph API.');
      timeoutErr.code = 'ECONNABORTED';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export interface MetaBatchSubRequest {
  method: 'GET';
  relative_url: string;
}

export interface MetaBatchSubResponse {
  code: number;
  body: any;
}

/**
 * Executa até 50 sub-requisições em 1 único POST na Meta Graph Batch API (HTTP/2 multiplexing + paralelismo server-side).
 */
export async function metaBatchPost(
  token: string,
  requests: MetaBatchSubRequest[],
  timeoutMs = 20000
): Promise<MetaBatchSubResponse[]> {
  const form = new URLSearchParams();
  form.set('access_token', token);
  form.set('include_headers', 'false');
  form.set('batch', JSON.stringify(requests));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${GRAPH_API_BASE}/`, {
      method: 'POST',
      body: form,
      signal: controller.signal
    });
    const text = await res.text();
    let raw: any = null;
    try {
      raw = text ? JSON.parse(text) : null;
    } catch {
      raw = null;
    }

    if (!res.ok || !Array.isArray(raw)) {
      const err: MetaHttpError = new Error(
        raw?.error?.message || `HTTP ${res.status} no Batch da Meta Graph API`
      );
      err.response = { status: res.status, data: raw };
      throw err;
    }

    return raw.map((item: any) => {
      if (!item) return { code: 500, body: { error: { message: 'Resposta vazia no batch Meta' } } };
      let parsedBody: any = null;
      if (typeof item.body === 'string') {
        try {
          parsedBody = JSON.parse(item.body);
        } catch {
          parsedBody = { error: { message: item.body } };
        }
      } else {
        parsedBody = item.body ?? null;
      }
      return {
        code: Number(item.code) || 500,
        body: parsedBody
      };
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      const timeoutErr: MetaHttpError = new Error('Tempo limite excedido no Batch da Meta Graph API.');
      timeoutErr.code = 'ECONNABORTED';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
