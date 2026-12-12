export interface DateInfo {
  year: number;
  month: number;
  day: number;
  dateStr: string;      // YYYY-MM-DD
  shortDate: string;    // DD/MM/YY
}

export type DatePresetId =
  | 'hoje'
  | 'ontem'
  | '7d'
  | '14d'
  | '30d'
  | 'este_mes'
  | 'mes_anterior';

function formatYmd(year: number, month: number, day: number): DateInfo {
  const mStr = String(month).padStart(2, '0');
  const dStr = String(day).padStart(2, '0');
  return {
    year,
    month,
    day,
    dateStr: `${year}-${mStr}-${dStr}`,
    shortDate: `${dStr}/${mStr}/${String(year).slice(2)}`
  };
}

function addDaysToYmd(base: DateInfo, deltaDays: number): DateInfo {
  const utcDate = new Date(Date.UTC(base.year, base.month - 1, base.day + deltaDays));
  return formatYmd(
    utcDate.getUTCFullYear(),
    utcDate.getUTCMonth() + 1,
    utcDate.getUTCDate()
  );
}

export function getDateInAccountTimezone(d: Date = new Date(), timezone = 'America/Sao_Paulo'): DateInfo {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const dateStr = formatter.format(d); // YYYY-MM-DD
    const [yStr, mStr, dStr] = dateStr.split('-');
    return formatYmd(parseInt(yStr, 10), parseInt(mStr, 10), parseInt(dStr, 10));
  } catch {
    return formatYmd(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }
}

export function getTodayRange(timezone = 'America/Sao_Paulo') {
  const info = getDateInAccountTimezone(new Date(), timezone);
  return {
    startDate: info.dateStr,
    endDate: info.dateStr,
    label: `Hoje (${info.shortDate})`,
    presetId: 'hoje' as DatePresetId
  };
}

export function getYesterdayRange(timezone = 'America/Sao_Paulo') {
  const todayInfo = getDateInAccountTimezone(new Date(), timezone);
  const info = addDaysToYmd(todayInfo, -1);
  return {
    startDate: info.dateStr,
    endDate: info.dateStr,
    label: `Ontem (${info.shortDate})`,
    presetId: 'ontem' as DatePresetId
  };
}

export function getLast7DaysRange(timezone = 'America/Sao_Paulo') {
  const todayInfo = getDateInAccountTimezone(new Date(), timezone);
  const startInfo = addDaysToYmd(todayInfo, -6); // 7 dias exatos incluindo hoje
  return {
    startDate: startInfo.dateStr,
    endDate: todayInfo.dateStr,
    label: `Últimos 7 dias (${startInfo.shortDate.slice(0, 5)} - ${todayInfo.shortDate.slice(0, 5)})`,
    presetId: '7d' as DatePresetId
  };
}

export function getLast14DaysRange(timezone = 'America/Sao_Paulo') {
  const todayInfo = getDateInAccountTimezone(new Date(), timezone);
  const startInfo = addDaysToYmd(todayInfo, -13); // 14 dias exatos incluindo hoje
  return {
    startDate: startInfo.dateStr,
    endDate: todayInfo.dateStr,
    label: `Últimos 14 dias (${startInfo.shortDate.slice(0, 5)} - ${todayInfo.shortDate.slice(0, 5)})`,
    presetId: '14d' as DatePresetId
  };
}

export function getLast30DaysRange(timezone = 'America/Sao_Paulo') {
  const todayInfo = getDateInAccountTimezone(new Date(), timezone);
  const startInfo = addDaysToYmd(todayInfo, -29); // 30 dias exatos incluindo hoje
  return {
    startDate: startInfo.dateStr,
    endDate: todayInfo.dateStr,
    label: `Últimos 30 dias (${startInfo.shortDate.slice(0, 5)} - ${todayInfo.shortDate.slice(0, 5)})`,
    presetId: '30d' as DatePresetId
  };
}

export function getThisMonthRange(timezone = 'America/Sao_Paulo') {
  const todayInfo = getDateInAccountTimezone(new Date(), timezone);
  const startInfo = formatYmd(todayInfo.year, todayInfo.month, 1);
  return {
    startDate: startInfo.dateStr,
    endDate: todayInfo.dateStr,
    label: `Este mês (${startInfo.shortDate.slice(0, 5)} - ${todayInfo.shortDate.slice(0, 5)})`,
    presetId: 'este_mes' as DatePresetId
  };
}

export function getLastMonthRange(timezone = 'America/Sao_Paulo') {
  const todayInfo = getDateInAccountTimezone(new Date(), timezone);
  const firstOfPrevUtc = new Date(Date.UTC(todayInfo.year, todayInfo.month - 2, 1));
  const lastOfPrevUtc = new Date(Date.UTC(todayInfo.year, todayInfo.month - 1, 0));

  const startInfo = formatYmd(
    firstOfPrevUtc.getUTCFullYear(),
    firstOfPrevUtc.getUTCMonth() + 1,
    firstOfPrevUtc.getUTCDate()
  );
  const endInfo = formatYmd(
    lastOfPrevUtc.getUTCFullYear(),
    lastOfPrevUtc.getUTCMonth() + 1,
    lastOfPrevUtc.getUTCDate()
  );

  return {
    startDate: startInfo.dateStr,
    endDate: endInfo.dateStr,
    label: `Mês anterior (${startInfo.shortDate.slice(0, 5)} - ${endInfo.shortDate.slice(0, 5)})`,
    presetId: 'mes_anterior' as DatePresetId
  };
}

export function getRangeByPreset(presetId: DatePresetId, timezone = 'America/Sao_Paulo') {
  switch (presetId) {
    case 'hoje':
      return getTodayRange(timezone);
    case 'ontem':
      return getYesterdayRange(timezone);
    case '7d':
      return getLast7DaysRange(timezone);
    case '14d':
      return getLast14DaysRange(timezone);
    case '30d':
      return getLast30DaysRange(timezone);
    case 'este_mes':
      return getThisMonthRange(timezone);
    case 'mes_anterior':
      return getLastMonthRange(timezone);
    default:
      return getTodayRange(timezone);
  }
}

export function detectPresetForRange(
  startDate: string,
  endDate: string,
  timezone = 'America/Sao_Paulo'
): DatePresetId | null {
  const candidates: DatePresetId[] = ['hoje', 'ontem', '7d', '14d', '30d', 'este_mes', 'mes_anterior'];
  for (const id of candidates) {
    const r = getRangeByPreset(id, timezone);
    if (r.startDate === startDate && r.endDate === endDate) {
      return id;
    }
  }
  return null;
}

export function formatDateRangeLabel(
  startDate: string,
  endDate: string,
  timezone = 'America/Sao_Paulo'
): string {
  const matchedPreset = detectPresetForRange(startDate, endDate, timezone);
  if (matchedPreset) {
    return getRangeByPreset(matchedPreset, timezone).label;
  }

  const formatDateDisplay = (dateStr: string) => {
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parts[2]}/${parts[1]}/${parts[0].slice(2)}`;
  };

  if (startDate === endDate) {
    return formatDateDisplay(startDate);
  }

  return `${formatDateDisplay(startDate)} - ${formatDateDisplay(endDate)}`;
}
