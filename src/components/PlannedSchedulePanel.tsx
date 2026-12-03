import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/auth-context';
import { API_BASE_URL, getAuthHeaders } from '../api/api';
import { storeRegions } from '../data/storeRegions';
import {
  BEAUTY_DIRECTORS_CONFIG,
  isStoreInBeautyDirectorScope,
} from '../data/beautyAuditConfig';
import { getTaipeiDateStr, getTaipeiTodayStr } from '../utils/time-utils';
import { normalizeStoreName, getBusinessDepartment, isInactiveManager } from '../utils/store-region';
import type { Manager, VisitRecord } from '../types';
import {
  buildMultiWeekDates,
  exportSchedulesToCsv,
  type PlannedScheduleItem,
  type RosterPerson,
  type ScheduleToast,
  type WeekChunk,
} from './planned-schedule/schedule-types';
import { PersonScheduleCard } from './planned-schedule/PersonScheduleCard';
import { ExecutiveScheduleTable } from './planned-schedule/ExecutiveScheduleTable';
import {
  PlannedScheduleModal,
  type ScheduleModalRequest,
} from './planned-schedule/PlannedScheduleModal';

export type { PlannedScheduleItem, RosterPerson };

interface Props {
  managers: Manager[];
  allActivities: VisitRecord[];
  initialTwoWeekSchedules?: PlannedScheduleItem[];
  focusPerson?: { name: string; ts: number } | null;
  onSchedulesMutated?: () => void;
}

/**
 * 獨立預排行程管理中心（涵蓋「每一位區經理預排行程」與「美容總監預排行程」）
 * 負責資料同步、權限名冊與 KPI 彙整，並組合長官一頁總表、主管週曆卡片與新增／編輯彈窗
 */
export const PlannedSchedulePanel: React.FC<Props> = ({
  managers,
  allActivities,
  initialTwoWeekSchedules,
  focusPerson = null,
  onSchedulesMutated,
}) => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const todayStr = getTaipeiTodayStr();

  const [anchorDate, setAnchorDate] = useState<string>(todayStr);
  const [viewWeeks, setViewWeeks] = useState<1 | 2>(2);
  const [roleTab, setRoleTab] = useState<'all' | 'manager' | 'beauty_director'>(() => {
    if (user?.role === 'beauty_director') return 'beauty_director';
    if (user?.role === 'manager') return 'manager';
    return 'all';
  });
  const [deptSubFilter, setDeptSubFilter] = useState<'all' | '營業一處' | '營業二處'>('all');
  const [onlyShowUnplanned, setOnlyShowUnplanned] = useState<boolean>(false);
  const [compactExecutiveTable, setCompactExecutiveTable] = useState<boolean>(
    () => user?.role === 'admin'
  );
  const [personKeyword, setPersonKeyword] = useState<string>('');

  const [schedules, setSchedules] = useState<PlannedScheduleItem[]>(() => initialTwoWeekSchedules || []);
  const [serverAreaManagers, setServerAreaManagers] = useState<RosterPerson[]>([]);
  const [serverBeautyDirectors, setServerBeautyDirectors] = useState<RosterPerson[]>([]);
  // 若首頁已預載本雙週預排，首幀直接顯示資料避免白等載入圈，同時背景同步最新名冊
  const [loading, setLoading] = useState<boolean>(() => !initialTwoWeekSchedules);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [toast, setToast] = useState<ScheduleToast | null>(null);
  const [modalRequest, setModalRequest] = useState<ScheduleModalRequest | null>(null);
  const [highlightedPersonName, setHighlightedPersonName] = useState<string | null>(null);

  const activeFetchControllerRef = useRef<AbortController | null>(null);
  const rosterLoadedRef = useRef<boolean>(false);
  const hasInitialDataRef = useRef<boolean>(Boolean(initialTwoWeekSchedules));
  const toastTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const handledFocusTsRef = useRef<number>(0);

  const weekDates = useMemo(() => buildMultiWeekDates(anchorDate, 0, viewWeeks), [anchorDate, viewWeeks]);
  const weekChunks = useMemo<WeekChunk[]>(() => {
    const chunks: WeekChunk[] = [];
    for (let w = 0; w < viewWeeks; w++) {
      const dates = weekDates.slice(w * 7, (w + 1) * 7);
      if (dates.length === 0) continue;
      const containsToday = dates[0] <= todayStr && todayStr <= dates[dates.length - 1];
      const baseLabel = viewWeeks === 1 ? '當週' : w === 0 ? '第 1 週' : '第 2 週';
      chunks.push({
        weekIndex: w,
        label: containsToday ? `${baseLabel}（本週）` : baseLabel,
        dates,
      });
    }
    return chunks;
  }, [weekDates, viewWeeks, todayStr]);

  const weekStart = weekDates[0];
  const weekEnd = weekDates[weekDates.length - 1];
  const periodLabel = viewWeeks === 2 ? '雙週' : '本週';

  // 本地保底名冊（若伺服器尚未回傳或離線時，從既有 managers 與 BEAUTY_DIRECTORS 合成完整名冊）
  const fallbackRoster = useMemo(() => {
    const mgrMap = new Map<string, RosterPerson>();
    for (const m of managers) {
      if (!m.storeName || m.storeName.includes('測試')) continue;
      for (const [name, title] of [
        [m.areaManagerName, '區經理'],
        [m.deputyManagerName, '副區主管'],
      ] as const) {
        const trimmed = (name || '').trim();
        if (!trimmed || trimmed === '無' || isInactiveManager(trimmed)) continue;
        if (!mgrMap.has(trimmed)) {
          mgrMap.set(trimmed, {
            name: trimmed,
            role: 'manager',
            title,
            department: getBusinessDepartment(m.region) || m.department || '',
            supervisor: m.directorName || '',
            region: m.region || '',
            nickname: '',
            stores: [],
          });
        }
        const entry = mgrMap.get(trimmed)!;
        if (title === '區經理') entry.title = '區經理';
        if (!entry.stores.includes(m.storeName)) {
          entry.stores.push(m.storeName);
        }
      }
    }

    const allStoresFlat: Array<{ region: string; store: string }> = [];
    for (const [reg, stList] of Object.entries(storeRegions)) {
      for (const st of stList) {
        allStoresFlat.push({ region: reg, store: st });
      }
    }

    const bds: RosterPerson[] = BEAUTY_DIRECTORS_CONFIG.map(bd => ({
      name: bd.name,
      role: 'beauty_director',
      title: '美容總監',
      department: bd.department,
      supervisor: bd.supervisor,
      region: bd.department === '美容一處' ? '新北/北桃/竹苗/宜花/嘉南' : '中投/彰雲/高雄/高屏 + 嘉義4店',
      nickname: bd.nickname,
      stores: allStoresFlat
        .filter(x => isStoreInBeautyDirectorScope(x.store, x.region, bd.department))
        .map(x => x.store),
    }));

    return {
      areaManagers: Array.from(mgrMap.values()),
      beautyDirectors: bds,
    };
  }, [managers]);

  const showToast = useCallback((type: 'success' | 'error', message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ type, message });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  // 切換登入帳號或角色時重新向後端拉取名冊，確保權限範圍一致
  useEffect(() => {
    rosterLoadedRef.current = false;
  }, [user?.name, user?.role]);

  const fetchWeekSchedules = useCallback(async (forceRoster = false) => {
    // 取消前一次尚未完成之請求，避免快速切週造成舊回應覆蓋最新畫面（Race Condition）
    activeFetchControllerRef.current?.abort();
    const controller = new AbortController();
    activeFetchControllerRef.current = controller;

    if (!hasInitialDataRef.current) {
      setLoading(true);
    }
    hasInitialDataRef.current = false;
    setFetchError(null);
    try {
      const params = new URLSearchParams({
        start_date: weekStart,
        end_date: weekEnd,
      });
      if (rosterLoadedRef.current && !forceRoster) {
        params.set('include_roster', 'false');
      }
      const res = await fetch(`${API_BASE_URL}/planned-schedules?${params.toString()}`, {
        headers: getAuthHeaders(),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `伺服器回應異常（HTTP ${res.status}）`);
      }
      const json = await res.json();
      if (controller.signal.aborted) return;

      setSchedules(Array.isArray(json.schedules) ? json.schedules : []);
      if (Array.isArray(json.areaManagers) || Array.isArray(json.beautyDirectors)) {
        rosterLoadedRef.current = true;
      }
      if (Array.isArray(json.areaManagers) && json.areaManagers.length > 0) {
        setServerAreaManagers(json.areaManagers);
      }
      if (Array.isArray(json.beautyDirectors) && json.beautyDirectors.length > 0) {
        setServerBeautyDirectors(json.beautyDirectors);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setFetchError(
        err instanceof Error
          ? `無法同步雲端預排行程：${err.message}`
          : '無法連線至伺服器同步預排行程，目前顯示先前資料。'
      );
    } finally {
      if (activeFetchControllerRef.current === controller) {
        setLoading(false);
      }
    }
  }, [weekStart, weekEnd]);

  useEffect(() => {
    fetchWeekSchedules();
  }, [fetchWeekSchedules]);

  useEffect(() => {
    return () => {
      activeFetchControllerRef.current?.abort();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // 由首頁長官速覽點選特定主管跳轉過來時，自動重設衝突篩選並平滑定位至該位主管列／卡片
  useEffect(() => {
    if (!focusPerson?.name || loading) return;
    if (handledFocusTsRef.current === focusPerson.ts) return;
    handledFocusTsRef.current = focusPerson.ts;

    const targetName = focusPerson.name;
    if (user?.role === 'admin') {
      setRoleTab('all');
      setDeptSubFilter('all');
      setOnlyShowUnplanned(false);
      setPersonKeyword('');
    }
    setHighlightedPersonName(targetName);

    const scrollTimer = window.setTimeout(() => {
      if (!compactExecutiveTable || user?.role !== 'admin') {
        const cardEl = document.getElementById(`planned-card-${targetName}`);
        if (cardEl) {
          cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }, 100);

    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedPersonName(prev => (prev === targetName ? null : prev));
      highlightTimerRef.current = null;
    }, 3500);

    return () => {
      window.clearTimeout(scrollTimer);
    };
  }, [focusPerson, loading, user?.role, compactExecutiveTable]);

  // 依人員姓名預先彙整當期行程
  const schedulesByPerson = useMemo(() => {
    const map = new Map<string, PlannedScheduleItem[]>();
    for (const s of schedules) {
      const list = map.get(s.personName);
      if (list) {
        list.push(s);
      } else {
        map.set(s.personName, [s]);
      }
    }
    return map;
  }, [schedules]);

  // 依 `personName|date` 分組
  const schedulesByPersonAndDate = useMemo(() => {
    const map = new Map<string, PlannedScheduleItem[]>();
    for (const s of schedules) {
      const key = `${s.personName}|${s.scheduleDate}`;
      const arr = map.get(key) || [];
      arr.push(s);
      map.set(key, arr);
    }
    return map;
  }, [schedules]);

  // 預先統計雙週各週筆數
  const weekChunkCounts = useMemo(() => {
    return weekChunks.map(chunk => {
      const start = chunk.dates[0];
      const end = chunk.dates[chunk.dates.length - 1];
      let count = 0;
      for (const s of schedules) {
        if (s.scheduleDate >= start && s.scheduleDate <= end) count += 1;
      }
      return count;
    });
  }, [weekChunks, schedules]);

  // KPI 基準名冊（不受搜尋與「僅顯示未排程」影響，確保分子恆不大於分母）
  const kpiAreaManagersBase = useMemo(() => {
    if (user?.role === 'beauty_director') return [];
    const base =
      serverAreaManagers.length > 0 ? serverAreaManagers : fallbackRoster.areaManagers;
    const activeManagers = base
      .filter(p => !isInactiveManager(p.name))
      .map(p => ({ ...p, department: getBusinessDepartment(p.region) || p.department }));
    const scoped =
      user?.role === 'manager'
        ? activeManagers.filter(p => p.name === user.name || p.stores.some(s => user.assigned_stores?.includes(s)))
        : activeManagers;
    if (deptSubFilter === 'all') return scoped;
    return scoped.filter(p => p.department === deptSubFilter);
  }, [user, serverAreaManagers, fallbackRoster.areaManagers, deptSubFilter]);

  const kpiBeautyDirectorsBase = useMemo(() => {
    if (user?.role === 'manager') return [];
    const base =
      serverBeautyDirectors.length > 0 ? serverBeautyDirectors : fallbackRoster.beautyDirectors;
    return user?.role === 'beauty_director' ? base.filter(p => p.name === user.name) : base;
  }, [user, serverBeautyDirectors, fallbackRoster.beautyDirectors]);

  // 畫面實際呈現之名冊
  const areaManagersRoster = useMemo(() => {
    const q = personKeyword.trim().toLowerCase();
    return kpiAreaManagersBase.filter(p => {
      if (onlyShowUnplanned && (schedulesByPerson.get(p.name)?.length || 0) > 0) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.region.toLowerCase().includes(q) ||
        p.department.toLowerCase().includes(q)
      );
    });
  }, [kpiAreaManagersBase, personKeyword, onlyShowUnplanned, schedulesByPerson]);

  const beautyDirectorsRoster = useMemo(() => {
    const q = personKeyword.trim().toLowerCase();
    return kpiBeautyDirectorsBase.filter(p => {
      if (onlyShowUnplanned && (schedulesByPerson.get(p.name)?.length || 0) > 0) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.nickname.toLowerCase().includes(q) ||
        p.department.toLowerCase().includes(q)
      );
    });
  }, [kpiBeautyDirectorsBase, personKeyword, onlyShowUnplanned, schedulesByPerson]);

  // 建立「實際已執行巡店／公務紀錄」快速查詢索引，自動判斷預排是否已完成
  const completedActivityLookup = useMemo(() => {
    const storeVisitSet = new Set<string>();
    const scheduleSet = new Set<string>();
    for (const act of allActivities) {
      const dStr = getTaipeiDateStr(act.createdAt);
      const mgr = (act.areaManagerName || '').trim();
      if (!dStr || !mgr) continue;
      if (['總部行程', '會議行程', '特殊行程'].includes(act.actionType || '')) {
        scheduleSet.add(`${mgr}|${dStr}`);
      } else if (act.storeName) {
        storeVisitSet.add(`${mgr}|${dStr}|${normalizeStoreName(act.storeName)}`);
        // 同區域正副主管若當天已巡該店也視為該店當日已巡
        storeVisitSet.add(`*|${dStr}|${normalizeStoreName(act.storeName)}|${act.auditType === 'beauty' ? 'beauty' : 'ops'}`);
      }
    }
    return { storeVisitSet, scheduleSet };
  }, [allActivities]);

  const isScheduleCompleted = useCallback(
    (item: PlannedScheduleItem): boolean => {
      if (item.storeName) {
        const normSt = normalizeStoreName(item.storeName);
        if (completedActivityLookup.storeVisitSet.has(`${item.personName}|${item.scheduleDate}|${normSt}`)) {
          return true;
        }
        if (
          item.personRole === 'manager' &&
          completedActivityLookup.storeVisitSet.has(`*|${item.scheduleDate}|${normSt}|ops`)
        ) {
          return true;
        }
      } else if (['總部會議', '教育訓練', '其他公務'].includes(item.scheduleType)) {
        return completedActivityLookup.scheduleSet.has(`${item.personName}|${item.scheduleDate}`);
      }
      return false;
    },
    [completedActivityLookup]
  );

  // 本週統計指標
  const weekStats = useMemo(() => {
    const mgrNameSet = new Set(kpiAreaManagersBase.map(p => p.name));
    const bdNameSet = new Set(kpiBeautyDirectorsBase.map(p => p.name));
    const scopedSchedules = schedules.filter(s =>
      s.personRole === 'beauty_director'
        ? bdNameSet.has(s.personName)
        : mgrNameSet.has(s.personName)
    );

    const totalCount = scopedSchedules.length;
    const mgrNamesWithPlan = new Set(
      scopedSchedules.filter(s => s.personRole === 'manager').map(s => s.personName)
    ).size;
    const bdNamesWithPlan = new Set(
      scopedSchedules.filter(s => s.personRole === 'beauty_director').map(s => s.personName)
    ).size;
    const trackable = scopedSchedules.filter(s => s.scheduleType !== '排休/休假');
    const completed = trackable.filter(s => isScheduleCompleted(s)).length;
    const completionRate =
      trackable.length > 0 ? Math.round((completed / trackable.length) * 100) : 0;

    return {
      totalCount,
      mgrNamesWithPlan,
      mgrTotal: kpiAreaManagersBase.length,
      bdNamesWithPlan,
      bdTotal: kpiBeautyDirectorsBase.length,
      completed,
      trackableTotal: trackable.length,
      completionRate,
    };
  }, [schedules, kpiAreaManagersBase, kpiBeautyDirectorsBase, isScheduleCompleted]);

  const allSelectablePeople = useMemo(
    () => [...areaManagersRoster, ...beautyDirectorsRoster],
    [areaManagersRoster, beautyDirectorsRoster]
  );

  const executiveTablePeople = useMemo(
    () => [
      ...(roleTab === 'beauty_director' ? [] : areaManagersRoster),
      ...(roleTab === 'manager' ? [] : beautyDirectorsRoster),
    ],
    [roleTab, areaManagersRoster, beautyDirectorsRoster]
  );

  const defaultTargetPerson = useMemo<RosterPerson | null>(() => {
    if (user?.role === 'beauty_director') {
      return beautyDirectorsRoster.find(p => p.name === user.name) || beautyDirectorsRoster[0] || null;
    }
    if (user?.role === 'manager') {
      return areaManagersRoster.find(p => p.name === user.name) || areaManagersRoster[0] || null;
    }
    return areaManagersRoster[0] || beautyDirectorsRoster[0] || null;
  }, [user, areaManagersRoster, beautyDirectorsRoster]);

  const defaultModalDateStr =
    anchorDate >= weekStart && anchorDate <= weekEnd ? anchorDate : weekStart;

  const openCreateModal = useCallback(
    (person: RosterPerson, dateStr?: string, presetType?: string) => {
      setModalRequest({ mode: 'create', person, dateStr, presetType });
    },
    []
  );

  const openEditModal = useCallback((item: PlannedScheduleItem) => {
    setModalRequest({ mode: 'edit', editingItem: item });
  }, []);

  const handleCloseModal = useCallback(() => {
    setModalRequest(null);
  }, []);

  const handleMutationSuccess = useCallback(
    async (message: string) => {
      showToast('success', message);
      await fetchWeekSchedules();
      onSchedulesMutated?.();
    },
    [showToast, fetchWeekSchedules, onSchedulesMutated]
  );

  const handleNavigateAudit = useCallback(
    (item: PlannedScheduleItem) => {
      navigate(
        item.personRole === 'beauty_director'
          ? `/beauty-audit?store=${encodeURIComponent(item.storeName)}`
          : `/audit?store=${encodeURIComponent(item.storeName)}`
      );
    },
    [navigate]
  );

  const handleExportCsv = useCallback(() => {
    exportSchedulesToCsv(schedules, weekStart, weekEnd, isScheduleCompleted);
  }, [schedules, weekStart, weekEnd, isScheduleCompleted]);

  const canManagePerson = useCallback(
    (person: RosterPerson): boolean =>
      user?.role === 'admin' ||
      user?.name === person.name ||
      (user?.role === 'manager' && person.role === 'manager'),
    [user?.role, user?.name]
  );

  return (
    <div className="space-y-5">
      {/* 頂部橫幅與週次控制列 */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl p-4 sm:p-5 shadow-md space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-indigo-500/25 border border-indigo-400/30 flex items-center justify-center shrink-0">
              <Calendar size={21} className="text-amber-300" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-amber-300 text-slate-950">
                  獨立排程中心
                </span>
                <h2 className="text-base sm:text-xl font-extrabold">
                  {user?.role === 'beauty_director'
                    ? '美容總監個人預排行程管理'
                    : user?.role === 'manager'
                      ? '區經理預排行程管理'
                      : '區經理 ＆ 美容總監 預排行程總覽'}
                </h2>
              </div>
              <p className="text-xs text-slate-300 mt-1">
                預設展開連續兩週（14 天）巡店門市與公務會議預排，並與實際巡店回報紀錄自動比對達成狀態
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {defaultTargetPerson && (
              <>
                <button
                  type="button"
                  onClick={() => openCreateModal(defaultTargetPerson)}
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-300 hover:bg-amber-200 text-slate-950 text-xs font-black shadow-sm active:scale-95 cursor-pointer transition-all"
                >
                  <Plus size={15} strokeWidth={2.6} />
                  <span>新增預排行程</span>
                </button>
                <button
                  type="button"
                  onClick={() => openCreateModal(defaultTargetPerson, undefined, '排休/休假')}
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-xs font-black shadow-sm active:scale-95 cursor-pointer transition-all"
                >
                  <span>🌴 預排休假／排休</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={schedules.length === 0}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40 text-white text-xs font-bold border border-white/15 cursor-pointer transition-colors"
            >
              <Download size={14} />
              <span>匯出{periodLabel}預排 CSV</span>
            </button>
          </div>
        </div>

        {/* 週次切換與角色篩選列 */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="inline-flex rounded-xl bg-white/10 p-0.5 border border-white/15">
              <button
                type="button"
                onClick={() => setViewWeeks(2)}
                className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-extrabold cursor-pointer transition-colors ${viewWeeks === 2 ? 'bg-amber-300 text-slate-950' : 'text-slate-200 hover:text-white'
                  }`}
              >
                雙週 (14天)
              </button>
              <button
                type="button"
                onClick={() => setViewWeeks(1)}
                className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-extrabold cursor-pointer transition-colors ${viewWeeks === 1 ? 'bg-amber-300 text-slate-950' : 'text-slate-200 hover:text-white'
                  }`}
              >
                單週 (7天)
              </button>
            </div>

            <button
              type="button"
              onClick={() => setAnchorDate(buildMultiWeekDates(anchorDate, -viewWeeks, 1)[0])}
              className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft size={14} />
              <span>{viewWeeks === 2 ? '前兩週' : '上一週'}</span>
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(todayStr)}
              className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer ${weekStart <= todayStr && todayStr <= weekEnd
                ? 'bg-amber-300 text-slate-950'
                : 'bg-white/10 hover:bg-white/20 text-white'
                }`}
            >
              {viewWeeks === 2 ? '本週起（兩週）' : '本週'}
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(buildMultiWeekDates(todayStr, 1, 1)[0])}
              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold cursor-pointer"
            >
              {viewWeeks === 2 ? '下週起' : '下一週'}
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(buildMultiWeekDates(anchorDate, viewWeeks, 1)[0])}
              className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <span>{viewWeeks === 2 ? '後兩週' : '後一週'}</span>
              <ChevronRight size={14} />
            </button>

            <div className="flex items-center gap-1.5 bg-white/10 border border-white/15 rounded-xl px-2.5 py-1">
              <span className="text-[11px] text-slate-300 font-semibold">起始週：</span>
              <input
                type="date"
                value={anchorDate}
                onChange={e => e.target.value && setAnchorDate(e.target.value)}
                className="text-xs font-bold text-white bg-transparent outline-none cursor-pointer"
              />
            </div>

            <span className="text-xs font-extrabold text-amber-200 ml-1">
              📅 {weekStart.replace(/-/g, '/')} ～ {weekEnd.replace(/-/g, '/')}（共 {weekDates.length} 天）
            </span>
          </div>

          {user?.role === 'admin' && (
            <div className="flex items-center gap-2 flex-wrap w-full">
              <button
                type="button"
                onClick={() => setCompactExecutiveTable(prev => !prev)}
                className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-extrabold border cursor-pointer transition-colors ${compactExecutiveTable
                  ? 'bg-emerald-400 text-slate-950 border-emerald-300'
                  : 'bg-white/10 text-white border-white/20 hover:bg-white/20'
                  }`}
              >
                {compactExecutiveTable ? '👑 長官一頁總表模式（開啟中）' : '切換為長官一頁總表'}
              </button>

              <div className="inline-flex rounded-xl bg-white/10 p-0.5 border border-white/15">
                {(
                  [
                    { id: 'all', label: '全部角色' },
                    { id: 'manager', label: '👔 區經理' },
                    { id: 'beauty_director', label: '🌸 美容總監' },
                  ] as const
                ).map(t => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setRoleTab(t.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${roleTab === t.id ? 'bg-white text-slate-900' : 'text-slate-200 hover:text-white'
                      }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {roleTab !== 'beauty_director' && (
                <div className="inline-flex rounded-xl bg-white/10 p-0.5 border border-white/15">
                  {(['all', '營業一處', '營業二處'] as const).map(dOpt => (
                    <button
                      key={dOpt}
                      type="button"
                      onClick={() => setDeptSubFilter(dOpt)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${deptSubFilter === dOpt ? 'bg-amber-300 text-slate-950' : 'text-slate-200 hover:text-white'
                        }`}
                    >
                      {dOpt === 'all' ? '全部處別' : dOpt}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => setOnlyShowUnplanned(prev => !prev)}
                className={`min-h-[34px] px-2.5 py-1 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${onlyShowUnplanned
                  ? 'bg-rose-500 text-white border-rose-400'
                  : 'bg-white/10 text-amber-200 border-white/15 hover:bg-white/20'
                  }`}
              >
                {onlyShowUnplanned ? `✓ 僅顯示${periodLabel}未排程` : `⚠️ 篩選${periodLabel}未排程`}
              </button>

              <div className="relative flex-1 min-w-[150px] sm:max-w-[200px] ml-auto">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={personKeyword}
                  onChange={e => setPersonKeyword(e.target.value)}
                  placeholder="搜尋主管或區域..."
                  className="w-full pl-7 pr-3 py-1.5 rounded-xl bg-white/10 border border-white/15 text-xs text-white placeholder-slate-400 outline-none focus:border-amber-300"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 預排 KPI 卡片 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div className="bg-white rounded-2xl border border-slate-200 border-t-4 border-t-indigo-600 p-3 sm:p-4 shadow-2xs">
          <div className="text-[11px] sm:text-xs font-extrabold text-indigo-700 flex items-center gap-1">
            <Calendar size={14} />
            <span>{periodLabel}預排總筆數</span>
          </div>
          <div className="text-2xl sm:text-3xl font-black text-slate-900 mt-1 tabular-nums">
            {weekStats.totalCount} <span className="text-xs font-bold text-slate-500">筆</span>
          </div>
          <div className="text-[11px] text-slate-500 font-semibold mt-1">
            {weekStart.slice(5)} ～ {weekEnd.slice(5)}
          </div>
        </div>

        {user?.role !== 'beauty_director' && (
          <div className="bg-white rounded-2xl border border-slate-200 border-t-4 border-t-blue-600 p-3 sm:p-4 shadow-2xs">
            <div className="text-[11px] sm:text-xs font-extrabold text-blue-700 flex items-center gap-1">
              <Users size={14} />
              <span>區經理已排人數</span>
            </div>
            <div className="text-2xl sm:text-3xl font-black text-blue-600 mt-1 tabular-nums">
              {weekStats.mgrNamesWithPlan}{' '}
              <span className="text-xs font-bold text-slate-500">/ {weekStats.mgrTotal} 位</span>
            </div>
            <div className="text-[11px] text-slate-500 font-semibold mt-1">
              涵蓋各區正／副區主管
            </div>
          </div>
        )}

        {user?.role !== 'manager' && (
          <div className="bg-white rounded-2xl border border-slate-200 border-t-4 border-t-rose-600 p-3 sm:p-4 shadow-2xs">
            <div className="text-[11px] sm:text-xs font-extrabold text-rose-700 flex items-center gap-1">
              <Sparkles size={14} />
              <span>美容總監已排人數</span>
            </div>
            <div className="text-2xl sm:text-3xl font-black text-rose-600 mt-1 tabular-nums">
              {weekStats.bdNamesWithPlan}{' '}
              <span className="text-xs font-bold text-slate-500">/ {weekStats.bdTotal} 位</span>
            </div>
            <div className="text-[11px] text-slate-500 font-semibold mt-1">
              美容一處 ＆ 美容二處
            </div>
          </div>
        )}

        <div className="bg-white rounded-2xl border border-slate-200 border-t-4 border-t-emerald-600 p-3 sm:p-4 shadow-2xs">
          <div className="text-[11px] sm:text-xs font-extrabold text-emerald-700 flex items-center gap-1">
            <CheckCircle2 size={14} />
            <span>預排實地達成率</span>
          </div>
          <div className="text-2xl sm:text-3xl font-black text-emerald-600 mt-1 tabular-nums">
            {weekStats.completionRate}%
          </div>
          <div className="text-[11px] text-slate-500 font-semibold mt-1">
            已完成 <strong className="text-emerald-700">{weekStats.completed}</strong> / {weekStats.trackableTotal} 筆
          </div>
        </div>
      </div>

      {/* 連線錯誤橫幅 */}
      {fetchError && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-900 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 shadow-2xs"
        >
          <div className="flex items-center gap-2 text-xs sm:text-sm font-bold min-w-0">
            <AlertTriangle size={16} className="text-rose-600 shrink-0" />
            <span>{fetchError}</span>
          </div>
          <button
            type="button"
            onClick={() => fetchWeekSchedules(true)}
            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold cursor-pointer transition-colors shrink-0"
          >
            <RefreshCw size={13} />
            <span>重新同步</span>
          </button>
        </div>
      )}

      {/* 主要內容區：載入中 / 長官一頁式總表 / 各主管卡片視圖 */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 flex flex-col items-center justify-center gap-2 text-slate-500">
          <Loader2 size={26} className="animate-spin text-indigo-600" />
          <span className="text-xs font-bold">正在同步雲端預排行程表...</span>
        </div>
      ) : compactExecutiveTable && user?.role === 'admin' ? (
        <ExecutiveScheduleTable
          people={executiveTablePeople}
          schedulesCount={schedules.length}
          schedulesByPerson={schedulesByPerson}
          schedulesByPersonAndDate={schedulesByPersonAndDate}
          weekChunks={weekChunks}
          weekChunkCounts={weekChunkCounts}
          viewWeeks={viewWeeks}
          anchorDate={anchorDate}
          periodLabel={periodLabel}
          todayStr={todayStr}
          highlightedPersonName={highlightedPersonName}
          focusNonce={focusPerson?.ts || 0}
          isScheduleCompleted={isScheduleCompleted}
          onCreateSchedule={openCreateModal}
          onEditSchedule={openEditModal}
        />
      ) : (
        <div className="space-y-6">
          {(roleTab === 'all' || roleTab === 'manager') && user?.role !== 'beauty_director' && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <h3 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
                  <span className="w-2.5 h-5 rounded-full bg-blue-600 inline-block" />
                  <span>👔 區經理預排行程（共 {areaManagersRoster.length} 位）</span>
                </h3>
                <span className="text-xs text-slate-500 font-semibold hidden sm:inline">
                  點擊任一日期「＋」可快速排定單間或多間順路門市
                </span>
              </div>

              <div className="space-y-3.5">
                {areaManagersRoster.map(person => (
                  <PersonScheduleCard
                    key={`${person.role}-${person.name}`}
                    person={person}
                    personWeekItems={schedulesByPerson.get(person.name) || []}
                    schedulesByPersonAndDate={schedulesByPersonAndDate}
                    weekChunks={weekChunks}
                    viewWeeks={viewWeeks}
                    periodLabel={periodLabel}
                    todayStr={todayStr}
                    canManage={canManagePerson(person)}
                    currentUserName={user?.name}
                    isAdmin={user?.role === 'admin'}
                    isHighlighted={highlightedPersonName === person.name}
                    isScheduleCompleted={isScheduleCompleted}
                    onCreateSchedule={openCreateModal}
                    onEditSchedule={openEditModal}
                    onNavigateAudit={handleNavigateAudit}
                  />
                ))}
              </div>
            </section>
          )}

          {(roleTab === 'all' || roleTab === 'beauty_director') && user?.role !== 'manager' && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <h3 className="text-sm sm:text-base font-extrabold text-rose-950 flex items-center gap-2">
                  <span className="w-2.5 h-5 rounded-full bg-rose-600 inline-block" />
                  <span>🌸 美容總監預排行程（共 {beautyDirectorsRoster.length} 位）</span>
                </h3>
                <span className="text-xs text-rose-700 font-semibold hidden sm:inline">
                  美容一處與美容二處獨立管理，自動對應轄屬區域門市
                </span>
              </div>

              <div className="space-y-3.5">
                {beautyDirectorsRoster.map(person => (
                  <PersonScheduleCard
                    key={`${person.role}-${person.name}`}
                    person={person}
                    personWeekItems={schedulesByPerson.get(person.name) || []}
                    schedulesByPersonAndDate={schedulesByPersonAndDate}
                    weekChunks={weekChunks}
                    viewWeeks={viewWeeks}
                    periodLabel={periodLabel}
                    todayStr={todayStr}
                    canManage={canManagePerson(person)}
                    currentUserName={user?.name}
                    isAdmin={user?.role === 'admin'}
                    isHighlighted={highlightedPersonName === person.name}
                    isScheduleCompleted={isScheduleCompleted}
                    onCreateSchedule={openCreateModal}
                    onEditSchedule={openEditModal}
                    onNavigateAudit={handleNavigateAudit}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* 新增／編輯預排行程彈窗 */}
      <PlannedScheduleModal
        request={modalRequest}
        allSelectablePeople={allSelectablePeople}
        schedules={schedules}
        todayStr={todayStr}
        defaultDateStr={defaultModalDateStr}
        isAdmin={user?.role === 'admin'}
        userDepartment={user?.department}
        onClose={handleCloseModal}
        onMutationSuccess={handleMutationSuccess}
      />

      {/* 輕量操作結果 Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-20 sm:bottom-6 right-4 left-4 sm:left-auto z-50 max-w-sm rounded-2xl px-4 py-3 shadow-lg border flex items-center gap-2.5 text-xs sm:text-sm font-extrabold ${toast.type === 'success'
            ? 'bg-slate-900 text-white border-slate-700'
            : 'bg-rose-600 text-white border-rose-500'
            }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle size={16} className="text-amber-300 shrink-0" />
          )}
          <span className="flex-1">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-white/70 hover:text-white cursor-pointer"
            aria-label="關閉通知"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
};
