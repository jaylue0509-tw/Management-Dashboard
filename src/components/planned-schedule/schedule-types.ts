export interface RosterPerson {
  name: string;
  role: 'manager' | 'beauty_director';
  title: string;
  department: string;
  supervisor: string;
  region: string;
  nickname: string;
  stores: string[];
}

export interface PlannedScheduleItem {
  id: string;
  personName: string;
  personRole: 'manager' | 'beauty_director';
  department: string;
  region: string;
  scheduleDate: string;
  timeSlot: '全天' | '上午' | '下午';
  scheduleType: string;
  storeName: string;
  note: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface WeekChunk {
  weekIndex: number;
  label: string;
  dates: string[];
}

export interface ScheduleToast {
  type: 'success' | 'error';
  message: string;
}

export const WEEKDAY_LABELS = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];
export const TIME_SLOTS: Array<'上午' | '下午' | '全天'> = ['上午', '下午', '全天'];

export const MANAGER_SCHEDULE_TYPES = [
  { id: '門市巡店', icon: '🏪', badgeCls: 'bg-blue-50 text-blue-800 border-blue-200' },
  { id: '總部會議', icon: '🏢', badgeCls: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  { id: '教育訓練', icon: '📚', badgeCls: 'bg-purple-50 text-purple-800 border-purple-200' },
  { id: '跨區支援', icon: '🤝', badgeCls: 'bg-amber-50 text-amber-800 border-amber-200' },
  { id: '排休/休假', icon: '🌴', badgeCls: 'bg-slate-100 text-slate-700 border-slate-300' },
  { id: '其他公務', icon: '📌', badgeCls: 'bg-teal-50 text-teal-800 border-teal-200' },
] as const;

export const BEAUTY_SCHEDULE_TYPES = [
  { id: '美容巡店', icon: '🌸', badgeCls: 'bg-rose-50 text-rose-800 border-rose-200' },
  { id: '技術考核/輔導', icon: '✂️', badgeCls: 'bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200' },
  { id: '總部會議', icon: '🏢', badgeCls: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  { id: '教育訓練', icon: '📚', badgeCls: 'bg-purple-50 text-purple-800 border-purple-200' },
  { id: '排休/休假', icon: '🌴', badgeCls: 'bg-slate-100 text-slate-700 border-slate-300' },
  { id: '其他公務', icon: '📌', badgeCls: 'bg-teal-50 text-teal-800 border-teal-200' },
] as const;

/**
 * 依據基準日期字串 (YYYY-MM-DD) 計算連續 N 週（每週週一至週日）的日期陣列
 * @param anchorDateStr 基準日期
 * @param weekOffset 起始週次偏移（以週為單位）
 * @param weekCount 連續週數（預設 2 週 = 14 天）
 */
export const buildMultiWeekDates = (anchorDateStr: string, weekOffset = 0, weekCount = 2): string[] => {
  const [y, m, d] = anchorDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + weekOffset * 7));
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const mon = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + diffToMon));
  const totalDays = Math.max(1, weekCount) * 7;
  return Array.from({ length: totalDays }, (_, idx) => {
    const dayDt = new Date(Date.UTC(mon.getUTCFullYear(), mon.getUTCMonth(), mon.getUTCDate() + idx));
    return dayDt.toISOString().slice(0, 10);
  });
};

/**
 * 依 YYYY-MM-DD 日期取得對應中文星期標籤
 */
export const getWeekdayLabel = (dateStr: string): string => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return WEEKDAY_LABELS[dow === 0 ? 6 : dow - 1];
};

/**
 * 依行程類型與角色取得顯示圖示與徽章樣式
 */
export const getScheduleBadgeMeta = (scheduleType: string, role: string) => {
  const allTypes = [...MANAGER_SCHEDULE_TYPES, ...BEAUTY_SCHEDULE_TYPES];
  const found = allTypes.find(t => t.id === scheduleType);
  if (found) return found;
  return role === 'beauty_director'
    ? { id: scheduleType, icon: '🌸', badgeCls: 'bg-rose-50 text-rose-800 border-rose-200' }
    : { id: scheduleType, icon: '🏪', badgeCls: 'bg-blue-50 text-blue-800 border-blue-200' };
};

/**
 * 將當期預排行程匯出為含 UTF-8 BOM 之 CSV 檔案並觸發下載
 */
export const exportSchedulesToCsv = (
  schedules: PlannedScheduleItem[],
  weekStart: string,
  weekEnd: string,
  isScheduleCompleted: (item: PlannedScheduleItem) => boolean
): void => {
  const header = ['日期', '星期', '角色', '處別', '區域', '姓名', '時段', '行程類型', '預計門市', '重點備註', '執行狀態'];
  const lines = [header.join(',')];

  const sorted = [...schedules].sort((a, b) =>
    `${a.personRole}-${a.personName}-${a.scheduleDate}`.localeCompare(
      `${b.personRole}-${b.personName}-${b.scheduleDate}`,
      'zh-TW'
    )
  );
  for (const s of sorted) {
    const wd = getWeekdayLabel(s.scheduleDate);
    const roleLabel = s.personRole === 'beauty_director' ? '美容總監' : '區經理';
    const statusLabel =
      s.scheduleType === '排休/休假'
        ? '排休'
        : isScheduleCompleted(s)
          ? '已完成'
          : '預排中';
    const cols = [
      s.scheduleDate,
      wd,
      roleLabel,
      s.department,
      s.region,
      s.personName,
      s.timeSlot,
      s.scheduleType,
      s.storeName,
      (s.note || '').replace(/"/g, '""'),
      statusLabel,
    ].map(v => `"${v}"`);
    lines.push(cols.join(','));
  }

  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `預排行程表_${weekStart}_至_${weekEnd}.csv`;
  a.click();
  URL.revokeObjectURL(url);
};
