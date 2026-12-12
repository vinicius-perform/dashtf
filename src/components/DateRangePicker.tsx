import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, Check } from 'lucide-react';
import {
  DatePresetId,
  getTodayRange,
  getYesterdayRange,
  getLast7DaysRange,
  getLast14DaysRange,
  getLast30DaysRange,
  getThisMonthRange,
  getLastMonthRange,
  formatDateRangeLabel
} from '../utils/timezone';

export interface DateRange {
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  label: string;
  presetId?: DatePresetId | null;
}

interface DateRangePickerProps {
  value: DateRange;
  onChange: (range: DateRange) => void;
  timezone?: string;
  align?: 'left' | 'right';
}

const PRESET_OPTIONS: Array<{
  id: DatePresetId;
  label: string;
  getRange: (tz?: string) => DateRange;
}> = [
  { id: 'hoje', label: 'Hoje', getRange: getTodayRange },
  { id: 'ontem', label: 'Ontem', getRange: getYesterdayRange },
  { id: '7d', label: 'Últimos 7 dias', getRange: getLast7DaysRange },
  { id: '14d', label: 'Últimos 14 dias', getRange: getLast14DaysRange },
  { id: '30d', label: 'Últimos 30 dias', getRange: getLast30DaysRange },
  { id: 'este_mes', label: 'Este mês', getRange: getThisMonthRange },
  { id: 'mes_anterior', label: 'Mês anterior', getRange: getLastMonthRange }
];

const MONTH_NAMES = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
];

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

export const DateRangePicker: React.FC<DateRangePickerProps> = ({
  value,
  onChange,
  timezone = 'America/Sao_Paulo',
  align = 'left'
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [tempStart, setTempStart] = useState<string | null>(null);

  const todayRange = getTodayRange(timezone);
  const initialParts = (value.startDate || todayRange.startDate).split('-');
  const initialYear = parseInt(initialParts[0], 10) || new Date().getFullYear();
  const initialMonth = (parseInt(initialParts[1], 10) || new Date().getMonth() + 1) - 1;

  const [startMonth, setStartMonth] = useState<number>(initialMonth);
  const [startYear, setStartYear] = useState<number>(initialYear);

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (value.startDate) {
      const parts = value.startDate.split('-');
      if (parts.length === 3) {
        setStartYear(parseInt(parts[0], 10));
        setStartMonth(parseInt(parts[1], 10) - 1);
      }
    }
  }, [value.startDate]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setTempStart(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        setTempStart(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const activePreset = useMemo(() => {
    if (!value.startDate || !value.endDate || tempStart) return null;
    for (const preset of PRESET_OPTIONS) {
      const pRange = preset.getRange(timezone);
      if (pRange.startDate === value.startDate && pRange.endDate === value.endDate) {
        return preset.id;
      }
    }
    return null;
  }, [value.startDate, value.endDate, timezone, tempStart]);

  const handlePresetSelect = (presetId: DatePresetId) => {
    const preset = PRESET_OPTIONS.find(p => p.id === presetId);
    if (!preset) return;

    const range = preset.getRange(timezone);
    setTempStart(null);

    const sParts = range.startDate.split('-');
    setStartYear(parseInt(sParts[0], 10));
    setStartMonth(parseInt(sParts[1], 10) - 1);

    onChange(range);
    setIsOpen(false);
  };

  const handlePrevMonth = () => {
    if (startMonth === 0) {
      setStartMonth(11);
      setStartYear(y => y - 1);
    } else {
      setStartMonth(m => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (startMonth === 11) {
      setStartMonth(0);
      setStartYear(y => y + 1);
    } else {
      setStartMonth(m => m + 1);
    }
  };

  const handleDateClick = (dayNum: number, mIdx: number, yNum: number) => {
    const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    const clickedStr = `${yNum}-${pad(mIdx + 1)}-${pad(dayNum)}`;

    if (!tempStart) {
      setTempStart(clickedStr);
    } else {
      const t1 = new Date(`${tempStart}T00:00:00`).getTime();
      const t2 = new Date(`${clickedStr}T00:00:00`).getTime();

      const finalStart = t2 < t1 ? clickedStr : tempStart;
      const finalEnd = t2 < t1 ? tempStart : clickedStr;

      setTempStart(null);
      onChange({
        startDate: finalStart,
        endDate: finalEnd,
        label: formatDateRangeLabel(finalStart, finalEnd, timezone),
        presetId: null
      });
      setIsOpen(false);
    }
  };

  const renderMonthGrid = (monthIdx: number, yearNum: number) => {
    const daysInMonth = new Date(yearNum, monthIdx + 1, 0).getDate();
    const firstDayOfWeek = new Date(yearNum, monthIdx, 1).getDay();
    const prevMonthDays = new Date(yearNum, monthIdx, 0).getDate();

    const fillerDays: number[] = [];
    for (let i = firstDayOfWeek - 1; i >= 0; i--) {
      fillerDays.push(prevMonthDays - i);
    }

    const days: number[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      days.push(d);
    }

    const previewStart = tempStart || value.startDate;
    const previewEnd = tempStart || value.endDate;
    const startMs = previewStart ? new Date(`${previewStart}T00:00:00`).getTime() : 0;
    const endMs = previewEnd ? new Date(`${previewEnd}T00:00:00`).getTime() : 0;
    const todayStr = todayRange.startDate;

    return (
      <div className="space-y-2">
        <div className="text-center font-bold text-xs text-zinc-900 capitalize tracking-wide">
          {MONTH_NAMES[monthIdx]} {yearNum}
        </div>

        <div className="grid grid-cols-7 text-center text-[10px] text-zinc-400 font-semibold uppercase mb-1">
          {WEEKDAYS.map((w, idx) => (
            <span key={idx}>{w}</span>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1 text-center text-xs">
          {fillerDays.map((fd, idx) => (
            <span key={`f-${idx}`} className="py-1.5 text-zinc-300 font-sans cursor-default">
              {fd}
            </span>
          ))}

          {days.map(d => {
            const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
            const cellDateStr = `${yearNum}-${pad(monthIdx + 1)}-${pad(d)}`;
            const cellMs = new Date(`${cellDateStr}T00:00:00`).getTime();

            const isStart = cellDateStr === previewStart;
            const isEnd = cellDateStr === previewEnd;
            const isInRange =
              startMs && endMs && cellMs >= Math.min(startMs, endMs) && cellMs <= Math.max(startMs, endMs);
            const isToday = cellDateStr === todayStr;

            return (
              <button
                key={d}
                type="button"
                onClick={() => handleDateClick(d, monthIdx, yearNum)}
                className={`py-1.5 rounded-md font-semibold text-xs transition-all relative cursor-pointer ${
                  isStart || isEnd
                    ? 'bg-zinc-900 text-brand-neon font-extrabold shadow-sm z-10'
                    : isInRange
                    ? 'bg-lime-100 text-zinc-900 font-bold'
                    : isToday
                    ? 'text-zinc-900 ring-1 ring-zinc-900/40 hover:bg-zinc-100'
                    : 'text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950'
                }`}
              >
                {d}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const nextMonthIdx = (startMonth + 1) % 12;
  const nextMonthYear = startMonth === 11 ? startYear + 1 : startYear;

  return (
    <div className={`relative ${isOpen ? 'z-50' : ''}`} ref={containerRef}>
      {/* Trigger Pill */}
      <button
        type="button"
        onClick={() => {
          setIsOpen(prev => !prev);
          setTempStart(null);
        }}
        className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all select-none cursor-pointer ${
          isOpen
            ? 'border border-zinc-900 text-zinc-900 bg-zinc-50 shadow-sm'
            : 'border border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:text-zinc-950 shadow-sm'
        }`}
      >
        <Calendar className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
        <span className="whitespace-nowrap">{value.label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-zinc-400 transition-transform ${isOpen ? 'rotate-180 text-zinc-900' : ''}`}
        />
      </button>

      {/* Popover Light Mode (Padrão Meta Ads) */}
      {isOpen && (
        <div
          className={`absolute ${
            align === 'right' ? 'right-0' : 'left-0'
          } top-full mt-2 bg-white border border-zinc-200 rounded-2xl shadow-2xl z-[100] overflow-hidden w-[690px] max-w-[94vw] animate-in fade-in zoom-in-95 duration-150`}
        >
          <div className="flex flex-col sm:flex-row">
            {/* Coluna de Presets Rápidos */}
            <div className="sm:w-48 bg-zinc-50 border-b sm:border-b-0 sm:border-r border-zinc-200 p-3 space-y-1 shrink-0">
              <div className="px-2.5 py-1 text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                Período rápido
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-1 gap-1">
                {PRESET_OPTIONS.map(preset => {
                  const isActive = activePreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handlePresetSelect(preset.id)}
                      className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-semibold transition-all text-left cursor-pointer ${
                        isActive
                          ? 'bg-zinc-900 text-white font-bold shadow-sm'
                          : 'text-zinc-700 hover:bg-zinc-200/60 hover:text-zinc-950'
                      }`}
                    >
                      <span className="truncate">{preset.label}</span>
                      {isActive && <Check className="w-3.5 h-3.5 text-brand-neon shrink-0 stroke-[3]" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Coluna de Calendário Duplo */}
            <div className="flex-1 p-4 space-y-3 bg-white">
              <div className="flex items-center justify-between border-b border-zinc-100 pb-2.5">
                <div className="text-xs font-semibold text-zinc-700">
                  {tempStart ? (
                    <span className="text-zinc-950 font-bold">
                      Início: {tempStart.split('-').reverse().join('/')} — clique na data final
                    </span>
                  ) : (
                    <span>Período personalizado</span>
                  )}
                </div>

                {!activePreset && !tempStart && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-zinc-900 text-brand-neon">
                    Personalizado
                  </span>
                )}
              </div>

              <div className="relative">
                <button
                  type="button"
                  onClick={handlePrevMonth}
                  className="absolute left-0 top-0 p-1 rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors z-10 cursor-pointer"
                  title="Mês anterior"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={handleNextMonth}
                  className="absolute right-0 top-0 p-1 rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors z-10 cursor-pointer"
                  title="Próximo mês"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 px-2 pt-0.5">
                  {renderMonthGrid(startMonth, startYear)}
                  {renderMonthGrid(nextMonthIdx, nextMonthYear)}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
