import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  getWeekdayLabel,
  type PlannedScheduleItem,
  type RosterPerson,
  type WeekChunk,
} from './schedule-types';

interface ExecutiveScheduleTableProps {
  people: RosterPerson[];
  schedulesCount: number;
  schedulesByPerson: Map<string, PlannedScheduleItem[]>;
  schedulesByPersonAndDate: Map<string, PlannedScheduleItem[]>;
  weekChunks: WeekChunk[];
  weekChunkCounts: number[];
  viewWeeks: 1 | 2;
  anchorDate: string;
  periodLabel: string;
  todayStr: string;
  highlightedPersonName?: string | null;
  focusNonce?: number;
  isScheduleCompleted: (item: PlannedScheduleItem) => boolean;
  onCreateSchedule: (person: RosterPerson, dateStr?: string, presetType?: string) => void;
  onEditSchedule: (item: PlannedScheduleItem) => void;
}

/**
 * 長官一頁式緊湊戰情總表
 * 支援一鍵切換第 1 週／第 2 週免拖捲軸，或 14 天並排搭配 ResizeObserver 動態頂部同步捲軸
 */
export const ExecutiveScheduleTable: React.FC<ExecutiveScheduleTableProps> = React.memo(({
  people,
  schedulesCount,
  schedulesByPerson,
  schedulesByPersonAndDate,
  weekChunks,
  weekChunkCounts,
  viewWeeks,
  anchorDate,
  periodLabel,
  todayStr,
  highlightedPersonName = null,
  focusNonce = 0,
  isScheduleCompleted,
  onCreateSchedule,
  onEditSchedule,
}) => {
  const [tableWeekFocus, setTableWeekFocus] = useState<'week1' | 'week2' | 'both'>('week1');
  const [tableScrollWidth, setTableScrollWidth] = useState<number>(1680);

  const tableCardRef = useRef<HTMLDivElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const tableElementRef = useRef<HTMLTableElement | null>(null);
  const theadRef = useRef<HTMLTableSectionElement | null>(null);
  const topScrollbarRef = useRef<HTMLDivElement | null>(null);
  const syncingScrollRef = useRef<'top' | 'table' | null>(null);

  const tableVisibleChunks = useMemo(() => {
    if (viewWeeks === 1 || tableWeekFocus === 'both') return weekChunks;
    if (tableWeekFocus === 'week2' && weekChunks[1]) return [weekChunks[1]];
    return weekChunks[0] ? [weekChunks[0]] : weekChunks;
  }, [viewWeeks, tableWeekFocus, weekChunks]);

  const tableVisibleDates = useMemo(
    () => tableVisibleChunks.flatMap(c => c.dates),
    [tableVisibleChunks]
  );

  const isTableSideBySide = viewWeeks === 2 && tableWeekFocus === 'both';

  const scrollExecutiveTableBy = useCallback((deltaX: number) => {
    const el = tableScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: deltaX, behavior: 'smooth' });
  }, []);

  const scrollExecutiveTableToEdge = useCallback((edge: 'start' | 'end') => {
    const el = tableScrollRef.current;
    if (!el) return;
    el.scrollTo({ left: edge === 'start' ? 0 : el.scrollWidth, behavior: 'smooth' });
  }, []);

  const handleTopScrollbarScroll = useCallback(() => {
    if (syncingScrollRef.current === 'table') return;
    if (!topScrollbarRef.current || !tableScrollRef.current) return;
    syncingScrollRef.current = 'top';
    tableScrollRef.current.scrollLeft = topScrollbarRef.current.scrollLeft;
    requestAnimationFrame(() => {
      syncingScrollRef.current = null;
    });
  }, []);

  const handleTableContainerScroll = useCallback(() => {
    if (syncingScrollRef.current === 'top') return;
    if (!topScrollbarRef.current || !tableScrollRef.current) return;
    syncingScrollRef.current = 'table';
    topScrollbarRef.current.scrollLeft = tableScrollRef.current.scrollLeft;
    requestAnimationFrame(() => {
      syncingScrollRef.current = null;
    });
  }, []);

  // 14 天並排時以 ResizeObserver 動態同步頂部捲軸寬度，避免內容撐開超過 1680px 時對不齊
  useEffect(() => {
    if (!isTableSideBySide) return;
    const container = tableScrollRef.current;
    const tableEl = tableElementRef.current;
    if (!container) return;

    const syncWidth = () => {
      const nextWidth = Math.max(container.scrollWidth, tableEl?.scrollWidth || 0, 1680);
      setTableScrollWidth(prev => (prev === nextWidth ? prev : nextWidth));
    };
    syncWidth();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncWidth);
    observer.observe(container);
    if (tableEl) observer.observe(tableEl);
    return () => observer.disconnect();
  }, [isTableSideBySide, tableVisibleDates, people.length]);

  // 切換週次或檢視焦點時自動將水平捲軸歸零，避免殘留捲動位置造成畫面偏移
  useEffect(() => {
    if (tableScrollRef.current) tableScrollRef.current.scrollLeft = 0;
    if (topScrollbarRef.current) topScrollbarRef.current.scrollLeft = 0;
  }, [tableWeekFocus, viewWeeks, anchorDate]);

  // 由首頁長官速覽點選特定主管跳轉過來時，先定位外層視窗再捲動內層凍結窗格，避免兩個 smooth scroll 同時執行互相取消
  useEffect(() => {
    if (!highlightedPersonName) return;

    let rafId = 0;
    const timer = window.setTimeout(() => {
      const cardEl = tableCardRef.current;
      const container = tableScrollRef.current;
      const rowEl = document.getElementById(`planned-row-${highlightedPersonName}`);
      if (!container || !rowEl) return;

      if (cardEl) {
        const cardTop = cardEl.getBoundingClientRect().top + window.scrollY;
        window.scrollTo({ top: Math.max(0, cardTop - 76), behavior: 'auto' });
      }

      rafId = window.requestAnimationFrame(() => {
        const containerRect = container.getBoundingClientRect();
        const rowRect = rowEl.getBoundingClientRect();
        const theadHeight = theadRef.current?.getBoundingClientRect().height || 84;
        const targetTop = container.scrollTop + (rowRect.top - containerRect.top) - theadHeight - 12;
        container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      });
    }, 140);

    return () => {
      window.clearTimeout(timer);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [highlightedPersonName, focusNonce, people.length]);

  return (
    <div ref={tableCardRef} className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden scroll-mt-[76px]">
      {/* 頂部固定控制列（位於凍結窗格正上方，永遠不遮擋日期表頭） */}
      <div className="bg-slate-50 border-b border-slate-200 px-3.5 sm:px-4 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-xs sm:text-sm font-extrabold text-slate-900">
            👑 全體主管一頁式{periodLabel}預排總表（點擊格子即可新增／修改）
          </div>
          <div className="flex items-center gap-3 text-[11px] font-bold text-slate-600">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500" /> 已實際完成
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-blue-500" /> 預排待執行
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-amber-400" /> {periodLabel}尚未排程
            </span>
          </div>
        </div>

        {viewWeeks === 2 && weekChunks.length >= 2 && (
          <div className="flex items-center justify-between gap-2 flex-wrap pt-1.5 border-t border-slate-200/80">
            {/* 一鍵點切：第 1 週 / 第 2 週 / 14 天並排 */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {[
                {
                  id: 'week1' as const,
                  label: `${weekChunks[0].label} (${weekChunks[0].dates[0].slice(5).replace('-', '/')}~${weekChunks[0].dates[6].slice(5).replace('-', '/')})`,
                  count: weekChunkCounts[0] || 0,
                  activeCls: 'bg-indigo-600 text-white border-indigo-600 shadow-xs',
                },
                {
                  id: 'week2' as const,
                  label: `${weekChunks[1].label} (${weekChunks[1].dates[0].slice(5).replace('-', '/')}~${weekChunks[1].dates[6].slice(5).replace('-', '/')})`,
                  count: weekChunkCounts[1] || 0,
                  activeCls: 'bg-amber-500 text-white border-amber-500 shadow-xs',
                },
                {
                  id: 'both' as const,
                  label: '14 天並排對照',
                  count: schedulesCount,
                  activeCls: 'bg-slate-900 text-white border-slate-900 shadow-xs',
                },
              ].map(tab => {
                const active = tableWeekFocus === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTableWeekFocus(tab.id)}
                    className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-extrabold border inline-flex items-center gap-1.5 cursor-pointer transition-all active:scale-95 ${
                      active
                        ? tab.activeCls
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-black ${
                        active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {tab.count}筆
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 右側快捷按鈕 */}
            <div className="flex items-center gap-1.5">
              {isTableSideBySide ? (
                <>
                  <button
                    type="button"
                    onClick={() => scrollExecutiveTableToEdge('start')}
                    className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer transition-colors"
                    title="移至第 1 週開頭"
                  >
                    <ChevronLeft size={14} />
                    <span>看第 1 週</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollExecutiveTableBy(-360)}
                    className="min-h-[32px] px-2 py-1 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs font-bold inline-flex items-center cursor-pointer"
                    title="往左捲動"
                    aria-label="往左捲動"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollExecutiveTableBy(360)}
                    className="min-h-[32px] px-2 py-1 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs font-bold inline-flex items-center cursor-pointer"
                    title="往右捲動"
                    aria-label="往右捲動"
                  >
                    <ChevronRight size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollExecutiveTableToEdge('end')}
                    className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white hover:bg-amber-50 text-amber-800 border border-amber-300 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer transition-colors"
                    title="移至第 2 週"
                  >
                    <span>看第 2 週</span>
                    <ChevronRight size={14} />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setTableWeekFocus(prev => (prev === 'week1' ? 'week2' : 'week1'))}
                  className="min-h-[32px] px-3 py-1 rounded-lg bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer transition-colors"
                >
                  {tableWeekFocus === 'week1' ? (
                    <>
                      <span>點看第 2 週</span>
                      <ChevronRight size={14} />
                    </>
                  ) : (
                    <>
                      <ChevronLeft size={14} />
                      <span>點回第 1 週</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        )}

        {/* 14 天並排時提供「頂部同步捲軸」，以 ResizeObserver 動態同步表格實際寬度 */}
        {isTableSideBySide && (
          <div
            ref={topScrollbarRef}
            onScroll={handleTopScrollbarScroll}
            className="overflow-x-auto pt-0.5"
            aria-label="頂部水平捲動條"
          >
            <div style={{ width: `${tableScrollWidth}px`, height: '6px' }} />
          </div>
        )}
      </div>

      {/* 凍結窗格捲動視窗：上下滾輪瀏覽各主管時鎖定上方日期與星期表頭，左右拉動時同步鎖定左側主管姓名欄 */}
      <div
        ref={tableScrollRef}
        onScroll={handleTableContainerScroll}
        className="overflow-auto max-h-[calc(100dvh-230px)] md:max-h-[calc(100dvh-220px)] min-h-[380px] relative [overflow-anchor:none]"
      >
        <table
          ref={tableElementRef}
          className={`w-full border-separate border-spacing-0 text-xs ${isTableSideBySide ? 'min-w-[1680px]' : 'min-w-[820px] lg:min-w-[920px]'}`}
        >
          <thead ref={theadRef} className="sticky top-0 z-20 shadow-[0_2px_6px_rgba(15,23,42,0.08)]">
            {viewWeeks > 1 && (
              <tr>
                <th className="sticky left-0 z-30 bg-slate-100 px-2.5 sm:px-3 py-1.5 text-left text-[11px] font-extrabold text-slate-500 border-b border-r border-slate-200 w-32 md:w-40 lg:w-44 xl:w-48 max-w-[136px] md:max-w-[168px] lg:max-w-[184px] xl:max-w-[200px]">
                  雙週分區
                </th>
                {tableVisibleChunks.map((chunk, cIdx) => (
                  <th
                    key={chunk.weekIndex}
                    colSpan={chunk.dates.length}
                    className={`px-2 py-1.5 text-center text-[11px] font-black border-b border-r border-slate-200 ${chunk.weekIndex === 0
                      ? 'bg-indigo-50 text-indigo-900'
                      : `bg-amber-50 text-amber-900 ${cIdx > 0 ? 'border-l-2 border-l-slate-300' : ''}`
                      }`}
                  >
                    {chunk.label}（{chunk.dates[0].slice(5).replace('-', '/')} ～ {chunk.dates[chunk.dates.length - 1].slice(5).replace('-', '/')}）
                  </th>
                ))}
              </tr>
            )}
            <tr>
              <th className="sticky left-0 z-30 bg-slate-100 px-2.5 sm:px-3 py-2.5 text-left font-extrabold text-slate-700 border-b border-r border-slate-200 w-32 md:w-40 lg:w-44 xl:w-48 max-w-[136px] md:max-w-[168px] lg:max-w-[184px] xl:max-w-[200px]">
                主管姓名 ／ 處別區域
              </th>
              {tableVisibleDates.map((dStr, idx) => {
                const isToday = dStr === todayStr;
                const isSecondWeekStart = isTableSideBySide && idx === 7;
                return (
                  <th
                    key={dStr}
                    className={`px-2 py-2.5 text-center font-extrabold border-b border-r border-slate-200 ${isToday ? 'bg-blue-50 text-blue-800' : 'bg-slate-50 text-slate-700'
                      } ${isSecondWeekStart ? 'border-l-2 border-l-slate-300' : ''}`}
                  >
                    <div>{getWeekdayLabel(dStr)}</div>
                    <div className="text-[11px] font-semibold opacity-80">
                      {dStr.slice(5).replace('-', '/')}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {people.map(person => {
              const isBeauty = person.role === 'beauty_director';
              const isHighlighted = highlightedPersonName === person.name;
              const totalForPerson = (schedulesByPerson.get(person.name) || []).length;
              return (
                <tr
                  key={`${person.role}-${person.name}`}
                  id={`planned-row-${person.name}`}
                  className={isHighlighted ? 'bg-blue-50/75' : undefined}
                >
                  <td
                    className={`sticky left-0 z-10 px-2.5 sm:px-3 py-2.5 border-b border-r border-slate-200 align-top w-32 md:w-40 lg:w-44 xl:w-48 max-w-[136px] md:max-w-[168px] lg:max-w-[184px] xl:max-w-[200px] transition-colors ${
                      isHighlighted
                        ? 'bg-blue-100/90 ring-2 ring-inset ring-blue-500'
                        : 'bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-extrabold text-slate-900">
                        {isBeauty ? '🌸 ' : '👔 '}
                        {person.name}
                        {person.nickname ? ` (${person.nickname})` : ''}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${totalForPerson === 0
                          ? 'bg-amber-100 text-amber-800'
                          : isBeauty
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-blue-100 text-blue-800'
                          }`}
                      >
                        {totalForPerson === 0 ? '未排' : `${totalForPerson}筆`}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                      {person.department}
                      {person.region ? ` · ${person.region}` : ''}
                    </div>
                  </td>

                  {tableVisibleDates.map((dStr, idx) => {
                    const cellItems = schedulesByPersonAndDate.get(`${person.name}|${dStr}`) || [];
                    const isToday = dStr === todayStr;
                    const isSecondWeekStart = isTableSideBySide && idx === 7;
                    return (
                      <td
                        key={dStr}
                        onClick={() => {
                          if (cellItems.length === 0) onCreateSchedule(person, dStr);
                        }}
                        className={`px-1.5 py-2 border-b border-r border-slate-100 align-top min-w-[108px] cursor-pointer hover:bg-slate-50 ${
                          isHighlighted
                            ? 'bg-blue-50/90'
                            : isToday
                              ? 'bg-blue-50/30'
                              : ''
                          } ${isSecondWeekStart ? 'border-l-2 border-l-slate-300' : ''}`}
                      >
                        <div className="space-y-1">
                          {cellItems.map(item => {
                            const done = isScheduleCompleted(item);
                            return (
                              <div
                                key={item.id}
                                onClick={ev => {
                                  ev.stopPropagation();
                                  onEditSchedule(item);
                                }}
                                className={`px-1.5 py-1 rounded border text-[11px] font-bold leading-tight hover:shadow-2xs ${done
                                  ? 'bg-emerald-600 text-white border-emerald-600'
                                  : isBeauty
                                    ? 'bg-rose-50 text-rose-900 border-rose-200'
                                    : 'bg-blue-50 text-blue-900 border-blue-200'
                                  }`}
                                title={item.note ? `${item.storeName || item.scheduleType}｜${item.note}` : undefined}
                              >
                                <div className="truncate">
                                  {item.timeSlot !== '全天' ? `[${item.timeSlot}] ` : ''}
                                  {item.storeName || item.scheduleType}
                                </div>
                              </div>
                            );
                          })}
                          <button
                            type="button"
                            onClick={ev => {
                              ev.stopPropagation();
                              onCreateSchedule(person, dStr);
                            }}
                            className="w-full py-0.5 rounded text-[10px] font-bold text-slate-400 hover:text-blue-600 hover:bg-blue-50/80 transition-colors cursor-pointer"
                          >
                            + 排程
                          </button>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
});

ExecutiveScheduleTable.displayName = 'ExecutiveScheduleTable';
