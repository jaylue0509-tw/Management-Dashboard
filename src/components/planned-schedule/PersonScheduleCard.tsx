import React from 'react';
import { Edit3, ExternalLink, MapPin, Plus } from 'lucide-react';
import {
  WEEKDAY_LABELS,
  getScheduleBadgeMeta,
  getWeekdayLabel,
  type PlannedScheduleItem,
  type RosterPerson,
  type WeekChunk,
} from './schedule-types';

interface PersonScheduleCardProps {
  person: RosterPerson;
  personWeekItems: PlannedScheduleItem[];
  schedulesByPersonAndDate: Map<string, PlannedScheduleItem[]>;
  weekChunks: WeekChunk[];
  viewWeeks: 1 | 2;
  periodLabel: string;
  todayStr: string;
  canManage: boolean;
  currentUserName?: string;
  isAdmin: boolean;
  isHighlighted?: boolean;
  isScheduleCompleted: (item: PlannedScheduleItem) => boolean;
  onCreateSchedule: (person: RosterPerson, dateStr?: string, presetType?: string) => void;
  onEditSchedule: (item: PlannedScheduleItem) => void;
  onNavigateAudit: (item: PlannedScheduleItem) => void;
}

/**
 * 單一人員預排行程卡片（桌面端 7 日／14 日週曆矩陣 ＋ 手機／平板直向快排橫滑條與雙欄清單）
 */
export const PersonScheduleCard: React.FC<PersonScheduleCardProps> = React.memo(({
  person,
  personWeekItems,
  schedulesByPersonAndDate,
  weekChunks,
  viewWeeks,
  periodLabel,
  todayStr,
  canManage,
  currentUserName,
  isAdmin,
  isHighlighted = false,
  isScheduleCompleted,
  onCreateSchedule,
  onEditSchedule,
  onNavigateAudit,
}) => {
  const isBeauty = person.role === 'beauty_director';

  return (
    <div
      id={`planned-card-${person.name}`}
      className={`bg-white rounded-2xl border overflow-hidden transition-all scroll-mt-[84px] ${
        isHighlighted
          ? 'border-blue-500 ring-2 ring-blue-400/70 shadow-md'
          : isBeauty
            ? 'border-rose-200 shadow-2xs'
            : 'border-slate-200 shadow-2xs'
      }`}
    >
      {/* 人員標頭列 */}
      <div
        className={`px-3.5 sm:px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 ${isBeauty
          ? 'bg-gradient-to-r from-rose-50 via-fuchsia-50 to-purple-50 border-rose-100'
          : 'bg-slate-50/90 border-slate-200/80'
          }`}
      >
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <span
            className={`px-2 py-0.5 rounded-md text-[11px] font-black ${isBeauty ? 'bg-rose-600 text-white' : 'bg-blue-600 text-white'
              }`}
          >
            {isBeauty ? '🌸 美容總監' : `👔 ${person.title}`}
          </span>
          <span className="text-sm sm:text-base font-extrabold text-slate-900">
            {person.name}
            {person.nickname ? ` (${person.nickname})` : ''}
          </span>
          {person.department && (
            <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-700">
              {person.department}
            </span>
          )}
          {person.region && (
            <span className="text-xs font-semibold text-slate-500 flex items-center gap-0.5">
              <MapPin size={12} className={isBeauty ? 'text-rose-500' : 'text-blue-500'} />
              {person.region}
            </span>
          )}
          {person.supervisor && isBeauty && (
            <span className="text-[11px] font-semibold text-rose-700">
              直屬長官：{person.supervisor}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs font-bold text-slate-600 mr-1">
            {periodLabel}已排 <strong className={isBeauty ? 'text-rose-600' : 'text-blue-600'}>{personWeekItems.length}</strong> 筆
          </span>
          {canManage && (
            <>
              <button
                type="button"
                onClick={() => onCreateSchedule(person, undefined, '排休/休假')}
                className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-extrabold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 shadow-2xs active:scale-95 cursor-pointer transition-all"
                title="快速新增排休／休假"
              >
                <span>🌴 排休/休假</span>
              </button>
              <button
                type="button"
                onClick={() => onCreateSchedule(person)}
                className={`min-h-[34px] inline-flex items-center gap-1 px-3 py-1 rounded-xl text-xs font-extrabold text-white shadow-2xs active:scale-95 cursor-pointer transition-all ${isBeauty
                  ? 'bg-gradient-to-r from-rose-600 to-fuchsia-600 hover:from-rose-500 hover:to-fuchsia-500'
                  : 'bg-blue-600 hover:bg-blue-700'
                  }`}
              >
                <Plus size={13} />
                <span>新增預排</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* 桌面端（>= lg）：支援單週 7 欄或雙週（第 1 週 ＋ 第 2 週）清晰雙排週曆矩陣 */}
      <div className="hidden lg:block divide-y divide-slate-200">
        {weekChunks.map(chunk => (
          <div key={chunk.weekIndex}>
            {viewWeeks > 1 && (
              <div className="px-3.5 py-1.5 bg-slate-50/90 border-b border-slate-100 flex items-center justify-between text-[11px] font-extrabold text-slate-600">
                <span>
                  {chunk.label} · {chunk.dates[0].slice(5).replace('-', '/')} ～ {chunk.dates[6].slice(5).replace('-', '/')}
                </span>
                <span className="text-slate-400 font-bold">
                  已排 {personWeekItems.filter(it => it.scheduleDate >= chunk.dates[0] && it.scheduleDate <= chunk.dates[6]).length} 筆
                </span>
              </div>
            )}
            <div className="grid grid-cols-7 divide-x divide-slate-100">
              {chunk.dates.map((dStr, idx) => {
                const dayItems = schedulesByPersonAndDate.get(`${person.name}|${dStr}`) || [];
                const isToday = dStr === todayStr;
                return (
                  <div
                    key={dStr}
                    className={`p-2.5 min-h-[116px] flex flex-col justify-between gap-1.5 transition-colors ${isToday ? 'bg-blue-50/40' : 'bg-white hover:bg-slate-50/50'
                      }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-2">
                        <span
                          className={`text-[11px] font-extrabold px-1.5 py-0.5 rounded-md ${isToday
                            ? 'bg-blue-600 text-white'
                            : idx >= 5
                              ? 'text-rose-600 bg-rose-50'
                              : 'text-slate-600 bg-slate-100'
                            }`}
                        >
                          {WEEKDAY_LABELS[idx]} {dStr.slice(5).replace('-', '/')}
                        </span>
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => onCreateSchedule(person, dStr)}
                            className="w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 cursor-pointer transition-colors"
                            title={`新增 ${person.name} 於 ${dStr} 之預排行程`}
                          >
                            <Plus size={13} />
                          </button>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        {dayItems.map(item => {
                          const badge = getScheduleBadgeMeta(item.scheduleType, item.personRole);
                          const done = isScheduleCompleted(item);
                          const canGoAudit =
                            !done &&
                            Boolean(item.storeName) &&
                            dStr <= todayStr &&
                            (currentUserName === item.personName || isAdmin);

                          return (
                            <div
                              key={item.id}
                              onClick={() => canManage && onEditSchedule(item)}
                              className={`group rounded-lg border p-1.5 text-xs transition-all ${done
                                ? 'bg-emerald-50/90 border-emerald-300 text-emerald-950'
                                : badge.badgeCls
                                } ${canManage ? 'cursor-pointer hover:shadow-xs' : ''}`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-extrabold truncate">
                                  {badge.icon} {item.storeName || item.scheduleType}
                                </span>
                                {item.timeSlot !== '全天' && (
                                  <span className="text-[10px] font-bold px-1 rounded bg-white/80 shrink-0">
                                    {item.timeSlot}
                                  </span>
                                )}
                              </div>
                              {item.note && (
                                <div className="text-[10px] opacity-80 truncate mt-0.5" title={item.note}>
                                  {item.note}
                                </div>
                              )}
                              <div className="flex items-center justify-between gap-1 mt-1">
                                {done ? (
                                  <span className="text-[10px] font-black text-emerald-700 flex items-center gap-0.5">
                                    ✓ 已完成
                                  </span>
                                ) : (
                                  <span className="text-[10px] opacity-65">預排中</span>
                                )}
                                {canGoAudit && (
                                  <button
                                    type="button"
                                    onClick={ev => {
                                      ev.stopPropagation();
                                      onNavigateAudit(item);
                                    }}
                                    className="text-[10px] font-black text-blue-700 hover:underline inline-flex items-center gap-0.5"
                                    title="直接帶入此門市填寫巡店表"
                                  >
                                    去填表 <ExternalLink size={9} />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* 手機與平板端（< lg）：直覺單手操作清單 ＋ 快速點日新增（支援雙週 14 天） */}
      <div className="lg:hidden p-3 space-y-2.5">
        {canManage && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
            {weekChunks.map(chunk => (
              <React.Fragment key={chunk.weekIndex}>
                {viewWeeks > 1 && (
                  <span className="shrink-0 px-2 py-1 rounded-lg bg-slate-800 text-white text-[10px] font-black">
                    {chunk.weekIndex === 0 ? 'W1' : 'W2'}
                  </span>
                )}
                {chunk.dates.map((dStr, idx) => {
                  const count = (schedulesByPersonAndDate.get(`${person.name}|${dStr}`) || []).length;
                  const isToday = dStr === todayStr;
                  return (
                    <button
                      key={dStr}
                      type="button"
                      onClick={() => onCreateSchedule(person, dStr)}
                      className={`shrink-0 min-h-[40px] px-2.5 py-1 rounded-xl border text-left flex flex-col items-center justify-center cursor-pointer active:scale-95 transition-all ${isToday
                        ? 'bg-blue-600 text-white border-blue-600'
                        : count > 0
                          ? 'bg-indigo-50/70 text-indigo-900 border-indigo-200'
                          : 'bg-slate-50 text-slate-600 border-slate-200'
                        }`}
                    >
                      <span className="text-[10px] font-bold">
                        {WEEKDAY_LABELS[idx]} {dStr.slice(5).replace('-', '/')}
                      </span>
                      <span className="text-[10px] font-black">
                        {count > 0 ? `已排 ${count}` : '+ 排程'}
                      </span>
                    </button>
                  );
                })}
              </React.Fragment>
            ))}
          </div>
        )}

        {personWeekItems.length === 0 ? (
          <div className="text-xs text-slate-400 py-3 text-center bg-slate-50/60 rounded-xl border border-dashed border-slate-200">
            {periodLabel}尚無預排行程，點選上方日期或右上角「＋ 新增預排」即可排定。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {personWeekItems.map(item => {
              const wdLabel = getWeekdayLabel(item.scheduleDate);
              const badge = getScheduleBadgeMeta(item.scheduleType, item.personRole);
              const done = isScheduleCompleted(item);
              const canGoAudit =
                !done &&
                Boolean(item.storeName) &&
                item.scheduleDate <= todayStr &&
                (currentUserName === item.personName || isAdmin);

              return (
                <div
                  key={item.id}
                  className={`rounded-xl border p-2.5 flex items-center justify-between gap-2 ${done ? 'bg-emerald-50/60 border-emerald-300' : 'bg-white border-slate-200'
                    }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-black px-2 py-0.5 rounded-md bg-slate-100 text-slate-800">
                        {item.scheduleDate.slice(5).replace('-', '/')} ({wdLabel})
                      </span>
                      {item.timeSlot !== '全天' && (
                        <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                          {item.timeSlot}
                        </span>
                      )}
                      <span className={`text-[11px] font-extrabold px-2 py-0.5 rounded-full border ${badge.badgeCls}`}>
                        {badge.icon} {item.storeName || item.scheduleType}
                      </span>
                      {done && (
                        <span className="text-[11px] font-black text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full">
                          ✓ 已完成巡店
                        </span>
                      )}
                    </div>
                    {item.note && (
                      <div className="text-xs text-slate-600 mt-1 leading-snug">{item.note}</div>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {canGoAudit && (
                      <button
                        type="button"
                        onClick={() => onNavigateAudit(item)}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg bg-blue-600 text-white text-xs font-extrabold cursor-pointer"
                      >
                        去填表
                      </button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => onEditSchedule(item)}
                        className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
                        title="編輯或刪除此預排"
                      >
                        <Edit3 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});

PersonScheduleCard.displayName = 'PersonScheduleCard';
