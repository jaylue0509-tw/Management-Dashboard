import React, { useCallback, useEffect, useState, useMemo, useRef, lazy, Suspense } from 'react';
import { HeaderBar } from '../components/HeaderBar';
import { MobileBottomNav } from '../components/MobileBottomNav';
import { SummaryCards } from '../components/SummaryCards';
import { ExecutiveSummary } from '../components/ExecutiveSummary';
import { ActivityWall, type ActivityCategoryFilter } from '../components/ActivityWall';
import { ManagerList, type ManagerStatusFilter } from '../components/ManagerList';
import type { DashboardSummary, Manager, VisitRecord } from '../types';
import { API_BASE_URL, getAuthHeaders, getDashboardData, getDashboardRevision } from '../api/api';
import { RefreshCw, ArrowUp, AlertTriangle } from 'lucide-react';
import { TopIssuesList } from '../components/TopIssuesList';
import { useAuth } from '../contexts/auth-context';
import { useNavigate } from 'react-router-dom';
import { normalizeUtcIso, getTaipeiDateStr, getTaipeiTodayStr, shiftDateStr, formatTaipeiReportTime, getMinutesAgo } from '../utils/time-utils';
import { normalizeStoreName, normalizeRegionName, compareRegion, getBusinessDepartment, getBusinessDirector, isInactiveManager } from '../utils/store-region';
import { buildExpenseDashboardReport, DEFAULT_SUBSIDY_PER_KM } from '../utils/mileage-calculator';
import { isStoreInBeautyDirectorScope } from '../data/beautyAuditConfig';
import {
  CUSTOM_HUBS_UPDATED_EVENT,
  customHubToGeoPoint,
  loadCustomHubPoints,
  syncCustomHubPointsFromServer,
  type StoredCustomHubs,
} from '../utils/address-geocoder';
import type { GeoPoint } from '../data/storeCoordinates';
import type { ActivityScheduleType } from '../components/modals/ActivityScheduleModal';
import type { ResolvingStoreInfo } from '../components/modals/UnresolvedStoreModal';
import type { PlannedScheduleItem } from '../components/planned-schedule/schedule-types';

// 延後動態載入重型分頁、圖表與彈窗組件，大幅縮減儀表板首屏 JS 體積
const OrganizationMap = lazy(() =>
  import('../components/OrganizationMap').then(m => ({ default: m.OrganizationMap }))
);
const MileageExpensePanel = lazy(() =>
  import('../components/MileageExpensePanel').then(m => ({ default: m.MileageExpensePanel }))
);
const AuditRouteMapPanel = lazy(() =>
  import('../components/AuditRouteMapPanel').then(m => ({ default: m.AuditRouteMapPanel }))
);
const BeautyDashboardPanel = lazy(() =>
  import('../components/BeautyDashboardPanel').then(m => ({ default: m.BeautyDashboardPanel }))
);
const PlannedSchedulePanel = lazy(() =>
  import('../components/PlannedSchedulePanel').then(m => ({ default: m.PlannedSchedulePanel }))
);
const ExecutivePlannedOverview = lazy(() =>
  import('../components/ExecutivePlannedOverview').then(m => ({ default: m.ExecutivePlannedOverview }))
);
const DashboardChartsSection = lazy(() =>
  import('../components/charts/DashboardChartsSection').then(m => ({ default: m.DashboardChartsSection }))
);
const AdminExpenseBanner = lazy(() =>
  import('../components/AdminExpenseBanner').then(m => ({ default: m.AdminExpenseBanner }))
);
const OverdueStoresBanner = lazy(() =>
  import('../components/OverdueStoresBanner').then(m => ({ default: m.OverdueStoresBanner }))
);
const ActivityScheduleModal = lazy(() =>
  import('../components/modals/ActivityScheduleModal').then(m => ({ default: m.ActivityScheduleModal }))
);
const UnresolvedStoreModal = lazy(() =>
  import('../components/modals/UnresolvedStoreModal').then(m => ({ default: m.UnresolvedStoreModal }))
);

const ChartsLoadingSkeleton = () => (
  <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4 mb-6 animate-pulse">
    {[1, 2, 3].map(i => (
      <div key={i} className="h-[290px] bg-white rounded-xl border border-gray-200 p-5 flex flex-col justify-between">
        <div className="h-4 w-32 bg-gray-200 rounded" />
        <div className="h-44 w-full bg-gray-100 rounded-lg" />
      </div>
    ))}
  </div>
);

const TabLoadingFallback = () => (
  <div className="bg-white rounded-2xl border border-slate-200 p-10 flex flex-col items-center justify-center gap-3 text-slate-500 shadow-xs">
    <div className="animate-spin rounded-full h-9 w-9 border-2 border-blue-600 border-t-transparent" />
    <span className="text-xs font-semibold">正在載入分頁模組...</span>
  </div>
);

const DashboardSkeleton = () => (
  <div className="animate-pulse flex flex-col gap-6" style={{ marginTop: 'var(--space-6)' }}>
    {/* Summary Cards Skeleton */}
    <div className="flex gap-4">
      {[1, 2, 3, 4].map(i => (
        <div key={i} className="skeleton-box" style={{ flex: 1, height: '120px', borderRadius: 'var(--radius-lg)' }}></div>
      ))}
    </div>
    {/* Layout Skeleton */}
    <div className="flex gap-6" style={{ alignItems: 'flex-start' }}>
      <div className="skeleton-box" style={{ width: '350px', height: '600px', borderRadius: 'var(--radius-lg)' }}></div>
      <div className="skeleton-box" style={{ flex: 1, height: '600px', borderRadius: 'var(--radius-lg)' }}></div>
    </div>
  </div>
);

const groupBy = <T, K extends keyof any>(list: T[], getKey: (item: T) => K) =>
  list.reduce((previous, currentItem) => {
    const group = getKey(currentItem);
    if (!previous[group]) previous[group] = [];
    previous[group].push(currentItem);
    return previous;
  }, {} as Record<K, T[]>);

const getTaipeiWeekBounds = (baseDateStr: string, offsetWeeks = 0) => {
  const [y, m, d] = baseDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetWeeks * 7));
  const dayOfWeek = dt.getUTCDay(); // 0 (Sun) .. 6 (Sat)
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const mon = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + diffToMonday));
  const sun = new Date(Date.UTC(mon.getUTCFullYear(), mon.getUTCMonth(), mon.getUTCDate() + 6));
  return {
    start: mon.toISOString().slice(0, 10),
    end: sun.toISOString().slice(0, 10),
  };
};

interface TodayPlannedLeaveItem {
  id: string;
  personName: string;
  personRole: 'manager' | 'beauty_director';
  department: string;
  region: string;
  timeSlot: string;
  note: string;
}

interface DashboardMemorySnapshot {
  cacheKey: string;
  managers: Manager[];
  allActivities: VisitRecord[];
  actionItems: any[];
  twoWeekPlannedSchedules: PlannedScheduleItem[];
  hasPreloadedPlannedSchedules: boolean;
  todayPlannedLeaves: TodayPlannedLeaveItem[];
  revision: number | null;
  fetchedAt: number;
  lastUpdatedAt: string;
}

// 頁面切換記憶體快取（5 分鐘內從巡店表／系統設定返回戰情牆立即呈現，背景靜默比對更新）
const DASHBOARD_MEMORY_TTL_MS = 5 * 60 * 1000;
let dashboardMemoryCache: DashboardMemorySnapshot | null = null;

export const DashboardPage: React.FC = () => {
  const { user } = useAuth();
  const userCacheKey = `${user?.sub || ''}|${user?.role || ''}`;
  const initialSnapshot =
    dashboardMemoryCache &&
    dashboardMemoryCache.cacheKey === userCacheKey &&
    Date.now() - dashboardMemoryCache.fetchedAt < DASHBOARD_MEMORY_TTL_MS
      ? dashboardMemoryCache
      : null;

  const lastSuccessfulFetchAtRef = useRef(initialSnapshot?.fetchedAt || 0);
  const lastRevisionCheckAtRef = useRef(initialSnapshot?.fetchedAt || 0);
  const lastRevisionRef = useRef<number | null>(initialSnapshot?.revision ?? null);
  const autoRefreshInFlightRef = useRef(false);
  const [activeTab, setActiveTab] = useState<'dashboard' | 'beauty' | 'planned' | 'route_map' | 'expense' | 'org_map' | 'map'>(() => {
    const qView = new URLSearchParams(window.location.search).get('view')?.trim();
    if (qView === 'beauty') return 'beauty';
    if (qView === 'planned') return 'planned';
    try {
      const savedUser = JSON.parse(localStorage.getItem('user') || 'null');
      if (savedUser?.role === 'beauty_director') return 'beauty';
    } catch {
      // 忽略解析異常
    }
    return 'dashboard';
  });
  const [routeMapInitialManager, setRouteMapInitialManager] = useState<string>('');
  const [routeMapInitialDate, setRouteMapInitialDate] = useState<string>('');
  const [plannedFocusPerson, setPlannedFocusPerson] = useState<{ name: string; ts: number } | null>(null);
  const [allActivities, setAllActivities] = useState<VisitRecord[]>(() => initialSnapshot?.allActivities || []);
  const [managers, setManagers] = useState<Manager[]>(() => initialSnapshot?.managers || []);
  const [actionItems, setActionItems] = useState<any[]>(() => initialSnapshot?.actionItems || []);
  const [twoWeekPlannedSchedules, setTwoWeekPlannedSchedules] = useState<PlannedScheduleItem[]>(
    () => initialSnapshot?.twoWeekPlannedSchedules || []
  );
  const [hasPreloadedPlannedSchedules, setHasPreloadedPlannedSchedules] = useState<boolean>(
    () => initialSnapshot?.hasPreloadedPlannedSchedules || false
  );
  const [todayPlannedLeaves, setTodayPlannedLeaves] = useState<TodayPlannedLeaveItem[]>(
    () => initialSnapshot?.todayPlannedLeaves || []
  );
  const [selectedManager, setSelectedManager] = useState<Manager | null>(null);
  const [selectedDepartment, setSelectedDepartment] = useState<string>('all');
  const [timeRange, setTimeRange] = useState<string>('day');
  const [customStartDate, setCustomStartDate] = useState<string>(() => {
    const qDate = new URLSearchParams(window.location.search).get('date')?.trim();
    return qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : getTaipeiTodayStr();
  });
  const [customEndDate, setCustomEndDate] = useState<string>(() => {
    const qDate = new URLSearchParams(window.location.search).get('date')?.trim();
    return qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : getTaipeiTodayStr();
  });
  const [loading, setLoading] = useState(!initialSnapshot);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string>(() => initialSnapshot?.lastUpdatedAt || '');
  const [showBackToTop, setShowBackToTop] = useState<boolean>(false);
  const [resolvingStore, setResolvingStore] = useState<ResolvingStoreInfo | null>(null);
  const [isSubmittingResolve, setIsSubmittingResolve] = useState(false);
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleModalMode, setScheduleModalMode] = useState<'create' | 'edit'>('create');
  const [scheduleModalPresetType, setScheduleModalPresetType] = useState<ActivityScheduleType>('總部行程');
  const [scheduleModalInitialRecord, setScheduleModalInitialRecord] = useState<VisitRecord | null>(null);
  const [scheduleModalManager, setScheduleModalManager] = useState('');
  const [focusedRecord, setFocusedRecord] = useState<{ id: string; ts: number } | null>(null);
  const [activityWallFilter, setActivityWallFilter] = useState<{ category: ActivityCategoryFilter; ts: number } | null>(null);
  const navigate = useNavigate();

  const handleTimeRangeChange = (nextRange: string) => {
    const todayStr = getTaipeiTodayStr();
    setTimeRange(nextRange);
    if (nextRange === 'day') {
      setCustomStartDate(todayStr);
      setCustomEndDate(todayStr);
    } else if (nextRange === 'week') {
      const w = getTaipeiWeekBounds(todayStr, 0);
      setCustomStartDate(w.start);
      setCustomEndDate(w.end);
    } else if (nextRange === 'last_week') {
      const w = getTaipeiWeekBounds(todayStr, -1);
      setCustomStartDate(w.start);
      setCustomEndDate(w.end);
    } else if (nextRange === 'month') {
      setCustomStartDate(`${todayStr.slice(0, 7)}-01`);
      setCustomEndDate(todayStr);
    }
  };

  const activities = useMemo(() => {
    if (timeRange === 'all') return allActivities;
    const todayStr = getTaipeiTodayStr();
    let startStr = customStartDate || todayStr;
    let endStr = customEndDate || startStr;
    if (timeRange === 'day') {
      startStr = customStartDate || todayStr;
      endStr = startStr;
    } else if (timeRange === 'week') {
      const w = getTaipeiWeekBounds(customStartDate || todayStr, 0);
      startStr = w.start;
      endStr = w.end;
    } else if (timeRange === 'last_week') {
      const w = getTaipeiWeekBounds(todayStr, -1);
      startStr = w.start;
      endStr = w.end;
    } else if (timeRange === 'month') {
      const baseMonth = (customStartDate || todayStr).slice(0, 7);
      return allActivities.filter(a => getTaipeiDateStr(a.createdAt).startsWith(baseMonth));
    }
    if (startStr > endStr) {
      const tmp = startStr;
      startStr = endStr;
      endStr = tmp;
    }
    return allActivities.filter(a => {
      const dStr = getTaipeiDateStr(a.createdAt);
      return dStr >= startStr && dStr <= endStr;
    });
  }, [allActivities, timeRange, customStartDate, customEndDate]);

  const canEditActivityRecord = (record: VisitRecord): boolean => {
    if (!user) return false;
    if (user.role === 'admin') return true;
    if (record.areaManagerName === user.name) return true;
    return managers.some(
      m =>
        (m.areaManagerName === user.name || m.deputyManagerName === user.name) &&
        (m.areaManagerName === record.areaManagerName || m.deputyManagerName === record.areaManagerName)
    );
  };

  const openCreateActivityModal = (
    mgrName?: string,
    presetType: ActivityScheduleType = '總部行程'
  ) => {
    const defaultMgr =
      mgrName ||
      (user?.role === 'manager'
        ? user.name
        : selectedManager?.areaManagerName || scheduleModalManager || managers[0]?.areaManagerName || '');
    setScheduleModalMode('create');
    setScheduleModalPresetType(presetType);
    setScheduleModalInitialRecord(null);
    setScheduleModalManager(defaultMgr);
    setScheduleModalOpen(true);
  };

  const openEditActivityModal = (record?: VisitRecord, fallbackMgrName?: string) => {
    const defaultMgr =
      fallbackMgrName ||
      (user?.role === 'manager'
        ? user.name
        : selectedManager?.areaManagerName || scheduleModalManager || managers[0]?.areaManagerName || '');
    setScheduleModalMode('edit');
    setScheduleModalInitialRecord(record || null);
    setScheduleModalManager(defaultMgr);
    setScheduleModalOpen(true);
  };

  const handleResolveStorePdca = async (storeName: string, afterPhotos?: string[]) => {
    if (isSubmittingResolve) return;
    setIsSubmittingResolve(true);
    try {
      // 若主管於彈窗內附上了改善後照片，先自動補入原巡店紀錄的「改善後 (After)」位置
      if (afterPhotos && afterPhotos.length > 0 && resolvingStore?.recordId) {
        const photoRes = await fetch(
          `${API_BASE_URL}/visit-records/${encodeURIComponent(resolvingStore.recordId)}/photos`,
          {
            method: 'PUT',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              appendPairs: afterPhotos.map(url => ({ beforeUrl: '', afterUrl: url })),
            }),
          }
        );
        if (!photoRes.ok) {
          const err = await photoRes.json().catch(() => ({}));
          throw new Error(err.detail || '改善後照片上傳失敗');
        }
      }

      const res = await fetch(`${API_BASE_URL}/pdca/resolve-store`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ storeName, resolvedBy: user?.name || '區主管' })
      });
      if (res.ok) {
        setResolvingStore(null);
        await fetchData(true);
        alert(
          afterPhotos && afterPhotos.length > 0
            ? `✅ 已將改善後照片存入原巡店紀錄，並將「${storeName}」標記為改善完成結案！`
            : `✅ 已將「${storeName}」標記為改善完成結案！`
        );
      } else {
        alert('結案儲存失敗，請稍後再試');
      }
    } catch (e) {
      console.error(e);
      alert(e instanceof Error ? e.message : '網路連線異常，請稍後再試');
    } finally {
      setIsSubmittingResolve(false);
    }
  };

  /**
   * 輕量同步兩週（本週週一 ～ 下週週日）預排行程與今日排休名單（不重拉名冊，用於舊版後端保底與預排異動後即時更新）
   */
  const refreshTwoWeekPlannedSchedules = useCallback(async () => {
    try {
      const todayStr = getTaipeiTodayStr();
      const thisW = getTaipeiWeekBounds(todayStr, 0);
      const nextW = getTaipeiWeekBounds(todayStr, 1);
      const params = new URLSearchParams({
        start_date: thisW.start,
        end_date: nextW.end,
        include_roster: 'false',
      });
      const res = await fetch(`${API_BASE_URL}/planned-schedules?${params.toString()}`, {
        headers: getAuthHeaders(),
      });
      if (!res.ok) return;
      const json = await res.json();
      const list: PlannedScheduleItem[] = (Array.isArray(json.schedules) ? json.schedules : []).filter(
        (s: any) => !isInactiveManager(s?.personName)
      );
      const leaves: TodayPlannedLeaveItem[] = list
        .filter(s => s.scheduleDate === todayStr && s.scheduleType === '排休/休假')
        .map(s => ({
          id: s.id,
          personName: s.personName,
          personRole: s.personRole,
          department: s.department,
          region: s.region,
          timeSlot: s.timeSlot || '全天',
          note: s.note || '',
        }));
      setTwoWeekPlannedSchedules(list);
      setHasPreloadedPlannedSchedules(true);
      setTodayPlannedLeaves(leaves);
      if (dashboardMemoryCache && dashboardMemoryCache.cacheKey === userCacheKey) {
        dashboardMemoryCache = {
          ...dashboardMemoryCache,
          twoWeekPlannedSchedules: list,
          hasPreloadedPlannedSchedules: true,
          todayPlannedLeaves: leaves,
        };
      }
    } catch {
      // 略過網路暫時異常，保留既有排休顯示
    }
  }, [userCacheKey]);

  const fetchData = async (isBackground = false) => {
    if (!isBackground && managers.length === 0 && allActivities.length === 0) setLoading(true);
    else setIsRefreshing(true);

    try {
      const data = await getDashboardData('all', 'all');
      if (data) {
        let validManagers = (data.managers || [])
          .filter((m: Manager) => !m.storeName?.includes('測試') && !m.storeName?.includes('文心秀泰'))
          .map((m: Manager) => {
            const region = normalizeRegionName(m.region);
            const department = getBusinessDepartment(region) || m.department;
            return {
              ...m,
              region,
              department,
              directorName: getBusinessDirector(department, region) || m.directorName,
              areaManagerName: isInactiveManager(m.areaManagerName) ? '' : m.areaManagerName,
              deputyManagerName: isInactiveManager(m.deputyManagerName) ? '' : m.deputyManagerName,
            };
          });
        let validActivities = (data.activities || []).filter((a: any) => {
          if (a.storeName?.includes('測試') || a.storeName?.includes('文心秀泰')) return false;
          if (a.recordId === '0ec0b2f0-45ee-44e6-8db4-4a6fddd15d3c') return false;
          if (Array.isArray(a.newActionItems) && a.newActionItems.some((item: any) => item?.desc?.includes('測試'))) return false;
          return true;
        }).map((a: any) => {
          // NOTE: 統一轉為帶 Z 的 UTC 字串，並即時計算距今分鐘數，避免今日篩選與回報時間偏移 8 小時
          const createdAt = normalizeUtcIso(a.createdAt);
          const normalizedRegion = a.region === '台南區' ? '嘉南區' : a.region;
          return { ...a, region: normalizedRegion, createdAt, timeAgoMinutes: getMinutesAgo(createdAt) };
        });
        let validActionItems = (data.actionItems || []).filter((i: any) => {
          if (i.storeName?.includes('測試') || i.storeName?.includes('文心秀泰')) return false;
          if (i.desc?.includes('測試') || i.issueDescription?.includes('測試')) return false;
          if (i.sourceRecordId === '0ec0b2f0-45ee-44e6-8db4-4a6fddd15d3c' || i.visitRecordId === '0ec0b2f0-45ee-44e6-8db4-4a6fddd15d3c') return false;
          return true;
        });

        if (user?.role === 'manager') {
          const mgrName = user.name;
          const assignedStores = new Set(user.assigned_stores || []);
          validManagers = validManagers.filter(
            (m: any) =>
              m.areaManagerName === mgrName ||
              m.deputyManagerName === mgrName ||
              assignedStores.has(m.storeName)
          );
          const coManagerNames = new Set<string>([mgrName]);
          validManagers.forEach((m: any) => {
            if (m.areaManagerName) coManagerNames.add(m.areaManagerName);
            if (m.deputyManagerName) coManagerNames.add(m.deputyManagerName);
          });
          validActivities = validActivities.filter(
            (a: any) => coManagerNames.has(a.areaManagerName) || assignedStores.has(a.storeName)
          );
          validActionItems = validActionItems.filter(
            (i: any) =>
              assignedStores.has(i.storeName) ||
              coManagerNames.has(i.assignee) ||
              coManagerNames.has(i.createdBy)
          );
        } else if (user?.role === 'beauty_director') {
          // 美容總監前端雙重保險隔離：依美容一處與美容二處（含戴欐蘐共同巡視之嘉義 4 店）切分，並僅留本人巡店紀錄
          const bdName = user.name;
          const assignedStores = new Set(user.assigned_stores || []);
          validManagers = validManagers.filter(
            (m: any) =>
              isStoreInBeautyDirectorScope(m.storeName, m.region, user.department) ||
              assignedStores.has(m.storeName)
          );
          const deptStoreSet = new Set<string>([
            ...assignedStores,
            ...validManagers.map((m: any) => m.storeName).filter(Boolean),
          ]);
          validActivities = validActivities.filter((a: any) => a.areaManagerName === bdName);
          validActionItems = validActionItems.filter(
            (i: any) =>
              i.createdBy === bdName ||
              (deptStoreSet.has(i.storeName) && i.auditDepartment === '美容')
          );
        }

        setManagers(validManagers);
        setAllActivities(validActivities);
        setActionItems(validActionItems);

        const nextPlannedSchedules: PlannedScheduleItem[] = Array.isArray(data.plannedSchedules)
          ? data.plannedSchedules.filter((s: any) => !isInactiveManager(s?.personName))
          : [];
        const hasServerPlanned = Array.isArray(data.plannedSchedules);
        const nextTodayLeaves: TodayPlannedLeaveItem[] = Array.isArray(data.todayPlannedLeaves)
          ? data.todayPlannedLeaves
          : [];

        if (hasServerPlanned) {
          setTwoWeekPlannedSchedules(nextPlannedSchedules);
          setHasPreloadedPlannedSchedules(true);
          setTodayPlannedLeaves(nextTodayLeaves);
        } else {
          if (Array.isArray(data.todayPlannedLeaves)) {
            setTodayPlannedLeaves(nextTodayLeaves);
          }
          void refreshTwoWeekPlannedSchedules();
        }

        const fetchedAt = Date.now();
        const nextRevision = typeof data.meta?.revision === 'number' ? data.meta.revision : null;
        const formattedUpdatedAt = new Date().toLocaleTimeString('zh-TW', {
          hour12: false,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          timeZone: 'Asia/Taipei',
        });
        lastSuccessfulFetchAtRef.current = fetchedAt;
        lastRevisionCheckAtRef.current = fetchedAt;
        lastRevisionRef.current = nextRevision;
        setLastUpdatedAt(formattedUpdatedAt);

        dashboardMemoryCache = {
          cacheKey: userCacheKey,
          managers: validManagers,
          allActivities: validActivities,
          actionItems: validActionItems,
          twoWeekPlannedSchedules: hasServerPlanned ? nextPlannedSchedules : twoWeekPlannedSchedules,
          hasPreloadedPlannedSchedules: hasServerPlanned || hasPreloadedPlannedSchedules,
          todayPlannedLeaves: Array.isArray(data.todayPlannedLeaves) ? nextTodayLeaves : todayPlannedLeaves,
          revision: nextRevision,
          fetchedAt,
          lastUpdatedAt: formattedUpdatedAt,
        };
      }
    } catch (err) {
      console.error("Failed to load dashboard data", err);
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  };

  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  useEffect(() => {
    // 若已有同帳號短期記憶體快取，先零延遲顯示舊畫面，並僅在 revision 異動時才背景更新
    if (lastSuccessfulFetchAtRef.current > 0 && lastRevisionRef.current !== null) {
      void (async () => {
        const status = await getDashboardRevision();
        if (!status || typeof status.revision !== 'number') return;
        lastRevisionCheckAtRef.current = Date.now();
        if (status.revision !== lastRevisionRef.current) {
          await fetchDataRef.current(true);
        }
      })();
    } else {
      fetchDataRef.current(); // 初始載入
    }

    // Check a tiny revision while visible; download the large dashboard only
    // after a write, or once daily as a safety refresh.
    const refreshIfStale = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastRevisionCheckAtRef.current < 30 * 60 * 1000) return;
      if (autoRefreshInFlightRef.current) return;
      autoRefreshInFlightRef.current = true;
      void (async () => {
        const status = await getDashboardRevision();
        if (!status || typeof status.revision !== 'number') return;
        lastRevisionCheckAtRef.current = Date.now();
        if (status.revision !== lastRevisionRef.current ||
          Date.now() - lastSuccessfulFetchAtRef.current >= 24 * 60 * 60 * 1000) {
          await fetchDataRef.current(true);
        }
      })().finally(() => {
        autoRefreshInFlightRef.current = false;
      });
    };
    const intervalId = window.setInterval(refreshIfStale, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', refreshIfStale);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', refreshIfStale);
    };
  }, []);

  // 監聽頁面捲動距離，顯示快速回到頂部懸浮按鈕
  useEffect(() => {
    const handleScroll = () => {
      setShowBackToTop(window.scrollY > 400);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // 同步讀取並監聽自訂出發起始點地址設定（登入時自動從後端資料庫拉取，手機／電腦／總部統一標準）
  const [customHubs, setCustomHubs] = useState<StoredCustomHubs>(() => loadCustomHubPoints());
  useEffect(() => {
    const syncHubs = () => setCustomHubs(loadCustomHubPoints());
    window.addEventListener(CUSTOM_HUBS_UPDATED_EVENT, syncHubs);
    syncCustomHubPointsFromServer().then(setCustomHubs);
    return () => window.removeEventListener(CUSTOM_HUBS_UPDATED_EVENT, syncHubs);
  }, []);

  const adminExpenseReport = useMemo(() => {
    if (!user) return null;
    const baseDate = customStartDate || getTaipeiTodayStr();
    const byMgr: Record<string, GeoPoint> = {};
    for (const [k, v] of Object.entries(customHubs.byManager || {})) {
      const pt = customHubToGeoPoint(v);
      if (pt) byMgr[k] = pt;
    }
    return buildExpenseDashboardReport({
      allActivities,
      periodActivities: activities,
      managers,
      selectedDepartment,
      targetDateStr: baseDate,
      targetMonthKey: baseDate.slice(0, 7),
      ratePerKm: DEFAULT_SUBSIDY_PER_KM,
      customHubPointsByManager: byMgr,
      globalCustomHubPoint: customHubToGeoPoint(customHubs.global),
      // 區主管僅能看到自己本人的車資與報核資料
      restrictToManagerName: user.role === 'manager' ? user.name : undefined,
    });
  }, [user, allActivities, activities, managers, selectedDepartment, customStartDate, customHubs]);

  const uniqueManagers = useMemo(() => {
    let sourceManagers = managers;
    if (user?.role === 'manager') {
      sourceManagers = managers.filter(
        m =>
          m.areaManagerName === user.name ||
          m.deputyManagerName === user.name ||
          (user.assigned_stores && user.assigned_stores.includes(m.storeName))
      );
    }
    const grouped = groupBy(sourceManagers, m => m.areaManagerName);
    let entries = Object.entries(grouped).filter(([name]) => Boolean(name));
    if (user?.role === 'manager') {
      entries = entries.filter(
        ([name, stores]) => name === user.name || stores.some(s => s.deputyManagerName === user.name)
      );
    }
    const SPECIAL_TYPES = new Set(['總部行程', '會議行程', '特殊行程']);
    return entries.map(([name, stores]) => {
      const deputyManagerName = stores.find(s => s.deputyManagerName)?.deputyManagerName?.trim() || '';
      const teamManagerNames = new Set([name, deputyManagerName].filter(Boolean));
      const regionStoresSet = new Set(stores.map(s => s.storeName));

      // 找出該區正／副主管或轄下門市於目前所選時間區間 / 指定日期內的動態
      const periodActivities = activities.filter(
        a =>
          teamManagerNames.has(a.areaManagerName) ||
          (!SPECIAL_TYPES.has(a.actionType) && regionStoresSet.has(a.storeName))
      );

      const periodStoreActivities = periodActivities.filter(a => !SPECIAL_TYPES.has(a.actionType));
      const periodScheduleActivities = periodActivities.filter(a => SPECIAL_TYPES.has(a.actionType));

      // 找出該主管在所選區間內填寫了哪些「獨立的門市」
      const visitedStores = Array.from(new Set(periodStoreActivities.map(a => a.storeName)));
      const todaySchedules = periodScheduleActivities.map(a => ({
        recordId: a.recordId,
        type: a.actionType,
        note: `${teamManagerNames.size > 1 && a.areaManagerName ? `[${a.areaManagerName}] ` : ''}${a.highlightDescription || a.immediateImprovement || a.storeName || a.actionType}`,
        rawNote: a.highlightDescription || a.immediateImprovement || '',
        duration: a.expectedStayMinutes,
        createdAt: a.createdAt,
      }));

      const todayVisitCount = visitedStores.length;
      const assignedStoreCount = stores.length;
      const region = stores[0]?.region || '';
      const expectedStayByStore = new Map<string, number>();
      periodActivities.forEach(a => {
        const key = `${a.actionType}-${a.storeName}`;
        const existing = expectedStayByStore.get(key) || 0;
        if ((a.expectedStayMinutes || 0) > existing) {
          expectedStayByStore.set(key, a.expectedStayMinutes || 0);
        }
      });
      const expectedStayMinutes = Array.from(expectedStayByStore.values()).reduce((acc, curr) => acc + curr, 0);

      let visitStatus: '尚未回填' | '巡店中' | '已完成' | '總部行程' | '會議行程' | '特殊行程' = '尚未回填';
      if (todaySchedules.length > 0 && todayVisitCount === 0) {
        visitStatus = todaySchedules[0].type as '總部行程' | '會議行程' | '特殊行程';
      } else if (todayVisitCount > 0 && todayVisitCount < assignedStoreCount) {
        visitStatus = '巡店中';
      } else if (todayVisitCount > 0 && todayVisitCount >= assignedStoreCount) {
        visitStatus = '已完成';
      }

      const expPrimary = adminExpenseReport?.managersReport.find(r => r.managerName === name);
      const expDeputy = deputyManagerName
        ? adminExpenseReport?.managersReport.find(r => r.managerName === deputyManagerName)
        : undefined;
      const dayEstimatedKm = Math.round(((expPrimary?.dayKm || 0) + (expDeputy?.dayKm || 0)) * 10) / 10;
      const dayEstimatedSubsidy = (expPrimary?.daySubsidy || 0) + (expDeputy?.daySubsidy || 0);
      const monthEstimatedKm = Math.round(((expPrimary?.monthKm || 0) + (expDeputy?.monthKm || 0)) * 10) / 10;
      const monthEstimatedSubsidy = (expPrimary?.monthSubsidy || 0) + (expDeputy?.monthSubsidy || 0);

      return {
        ...stores[0],
        areaManagerName: name,
        deputyManagerName,
        region,
        assignedStoreCount,
        todayVisitCount,
        visitStatus,
        visitedStores,
        todaySchedules,
        expectedStayMinutes,
        dayEstimatedKm,
        dayEstimatedSubsidy,
        monthEstimatedKm,
        monthEstimatedSubsidy,
      };
    });
  }, [managers, activities, user, adminExpenseReport]);

  const filteredManagers = useMemo(() => {
    // 區主管只看自己，不受處別篩選干擾
    if (user?.role === 'manager') return uniqueManagers;
    if (selectedDepartment === 'all') return uniqueManagers;

    // 將「營業一處」轉為「一處」作為關鍵字比對
    const keyword = selectedDepartment.replace('營業', '');
    return uniqueManagers.filter(m => m.department.includes(keyword) || m.department === selectedDepartment);
  }, [uniqueManagers, selectedDepartment, user]);

  // 彙整「今日排休人員」名單（同步合併「預排行程表」與「當日活動內容」兩處來源並去重）
  const todayLeavePeople = useMemo(() => {
    const todayStr = getTaipeiTodayStr();
    const mgrMetaMap = new Map<string, { region: string; department: string }>();
    for (const m of managers) {
      const reg = normalizeRegionName(m.region);
      const dept = getBusinessDepartment(reg) || m.department || '';
      if (m.areaManagerName && !mgrMetaMap.has(m.areaManagerName)) {
        mgrMetaMap.set(m.areaManagerName, { region: reg, department: dept });
      }
      if (m.deputyManagerName && !mgrMetaMap.has(m.deputyManagerName)) {
        mgrMetaMap.set(m.deputyManagerName, { region: reg, department: dept });
      }
    }

    const cleanLeaveNote = (raw?: string): string => {
      const text = (raw || '')
        .replace(/^🌴\s*/u, '')
        .replace(/^排休[／/]休假[：:]\s*/u, '')
        .trim();
      return text || '排休/休假';
    };

    const byName = new Map<
      string,
      {
        personName: string;
        personRole: 'manager' | 'beauty_director';
        region: string;
        department: string;
        timeSlot: string;
        note: string;
        source: 'planned' | 'activity';
        activityRecord?: VisitRecord;
      }
    >();

    // 1. 來源一：預排行程表今日排休
    for (const item of todayPlannedLeaves) {
      const name = (item.personName || '').trim();
      if (!name || isInactiveManager(name)) continue;
      const meta = mgrMetaMap.get(name);
      const region = item.region || meta?.region || '';
      const department = item.department || meta?.department || '';
      byName.set(name, {
        personName: name,
        personRole: item.personRole,
        region,
        department,
        timeSlot: item.timeSlot || '全天',
        note: cleanLeaveNote(item.note),
        source: 'planned',
      });
    }

    // 2. 來源二：當日活動紀錄今日排休（若有則補充／覆蓋，並保留紀錄以便直接點選修改）
    const leaveKeywordRe = /排休|休假|特休|補休|事假|病假|公假/;
    for (const act of allActivities) {
      if (getTaipeiDateStr(act.createdAt) !== todayStr) continue;
      const isLeaveAct =
        act.storeName === '排休/休假' ||
        act.actionType === '排休/休假' ||
        (['特殊行程', '總部行程', '會議行程'].includes(act.actionType) &&
          leaveKeywordRe.test(`${act.storeName || ''} ${act.highlightDescription || ''}`));
      if (!isLeaveAct) continue;

      const name = (act.areaManagerName || '').trim();
      if (!name || isInactiveManager(name)) continue;
      const meta = mgrMetaMap.get(name);
      const existing = byName.get(name);
      const role: 'manager' | 'beauty_director' =
        act.auditType === 'beauty' ? 'beauty_director' : existing?.personRole || 'manager';

      byName.set(name, {
        personName: name,
        personRole: role,
        region: existing?.region || normalizeRegionName(act.region) || meta?.region || '',
        department: existing?.department || meta?.department || '',
        timeSlot: existing?.timeSlot || '全天',
        note: cleanLeaveNote(act.highlightDescription || existing?.note),
        source: 'activity',
        activityRecord: act,
      });
    }

    const list = Array.from(byName.values());
    if (user?.role === 'admin' && selectedDepartment !== 'all') {
      const keyword = selectedDepartment.replace('營業', '');
      return list.filter(
        p =>
          p.personRole === 'beauty_director' ||
          p.department === selectedDepartment ||
          p.department.includes(keyword)
      );
    }
    return list;
  }, [todayPlannedLeaves, allActivities, managers, selectedDepartment, user?.role]);

  const filteredActivities = useMemo(() => {
    // 區主管只看自己與轄下門市的動態
    if (user?.role === 'manager') return activities;
    if (selectedDepartment === 'all') return activities;
    const validManagerNames = new Set<string>();
    filteredManagers.forEach(m => {
      if (m.areaManagerName) validManagerNames.add(m.areaManagerName);
      if (m.deputyManagerName) validManagerNames.add(m.deputyManagerName);
    });
    return activities.filter(a => validManagerNames.has(a.areaManagerName));
  }, [activities, filteredManagers, selectedDepartment, user]);

  const targetActivities = useMemo(() => {
    if (selectedManager) {
      const targetMgrNames = new Set(
        [selectedManager.areaManagerName, selectedManager.deputyManagerName].filter(Boolean)
      );
      const targetStoreNames = new Set(
        managers
          .filter(
            m =>
              m.region === selectedManager.region ||
              m.areaManagerName === selectedManager.areaManagerName
          )
          .map(m => m.storeName)
      );
      return filteredActivities.filter(
        a => targetMgrNames.has(a.areaManagerName) || targetStoreNames.has(a.storeName)
      );
    }
    return filteredActivities;
  }, [filteredActivities, selectedManager, managers]);

  const { dynamicSummary, radarData, pieData, riskData, topIssues, unresolvedStores } = useMemo(() => {
    let abnormalCount = 0;
    let highlightCount = 0;
    const expectedStayByStore = new Map<string, number>();

    // Calculate Coverage
    const moduleScores = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    const moduleCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

    const latestRatingByStore = new Map<string, { rating: string, activity: VisitRecord }>();
    let subItemCounts: Record<string, number> = {};

    // Calculate Issues
    let issuesDistribution = {
      '行銷檔期': 0,
      '陳列損耗': 0,
      '寵物專業': 0,
      '人員服務': 0,
      '環境設備': 0,
      '經營數據': 0
    };

    let subItemStores: Record<string, Map<string, { reportTime: string, recordId: string }>> = {};
    let issuesStores: Record<string, Map<string, { reasons: string[], reportTime: string }>> = {
      '行銷檔期': new Map(), '陳列損耗': new Map(), '寵物專業': new Map(),
      '人員服務': new Map(), '環境設備': new Map(), '經營數據': new Map()
    };

    const CATEGORY_NAMES = ['行銷與檔期執行', '商品陳列與損耗管理', '寵物專業服務與照護', '人員服務與顧客體驗', '門市環境與設備安全', '經營數據與團隊管理'];
    const ITEM_NAMES: Record<string, string> = {
      'core-1': '環境異味與清潔', 'core-2': '櫃檯焦點陳列', 'core-3': '人員狀態與迎賓',
      '1-1': '檔期 POP 與宣傳物', '1-2': '主題陳列與佈置', '1-3': '檔期主打商品備貨', '1-4': '結帳區加價購專區',
      '2-1': '排面平整與拉面', '2-2': '效期與先進先出', '2-3': '臨期品與損耗處置', '2-4': '高單價與高損品防竊', '2-5': 'PB 與高毛利商品陳列',
      '3-1': '美容房環境與衛生', '3-2': '美容操作 SOP 與安全', '3-3': '活體照護與環境', '3-4': '保健/醫療專區維護',
      '4-1': '儀容儀態與招呼', '4-2': '專業導購與衛教', '4-3': '櫃檯結帳與附加銷售',
      '5-1': '門面與整體環境清潔', '5-2': '賣場氣氛與燈光空調', '5-3': '後勤倉庫與公安動線', '5-4': '系統與設備安全運作',
      '6-1': '業績與 KPI 指標跟進', '6-2': '人員 1-on-1 面談紀錄', '6-3': '團隊士氣與排班合理性'
    };

    targetActivities.forEach(a => {
      if (a.actionType === '總部行程' || a.actionType === '會議行程' || a.actionType === '特殊行程') {
        a.abnormalFlag = false;
        return;
      }
      const coreAbnormals = (a as any).coreChecks
        ? Object.entries((a as any).coreChecks).filter(([_, val]) => val === '缺失')
        : [];
      const categoryAbnormals = a.categoryChecks
        ? Object.entries(a.categoryChecks).filter(([_, val]) => val === '缺失' || val === '待改善')
        : [];
      const abnormalChecks = [...coreAbnormals, ...categoryAbnormals];

      let hasRealDefectInNotes = false;
      if (a.immediateImprovement) {
        const lines = a.immediateImprovement.split('\n').filter(line => line.trim() && !line.includes('紀錄缺失項目'));
        for (const line of lines) {
          const sepIdx = line.indexOf('：') !== -1 ? line.indexOf('：') : line.indexOf(':');
          const hasSep = sepIdx !== -1;
          const title = hasSep ? line.substring(0, sepIdx).trim() : line;
          const content = hasSep ? line.substring(sepIdx + 1).trim() : '';

          const isNeutral = title.includes('姓名') || title.includes('簽名') || title.includes('反饋') || title.includes('店名');
          const isOk = hasSep
            ? (!content || content === '無' || content === '無缺失' || content === '正常')
            : (title === '無' || title === '無缺失' || title === '正常');

          if (!isNeutral && !isOk) {
            hasRealDefectInNotes = true;
            break;
          }
        }
      }

      if (abnormalChecks.length > 0 || hasRealDefectInNotes) {
        abnormalCount++;
        // If we want to override the property so that ActivityWall gets it cleanly, we can do:
        a.abnormalFlag = true;
      } else {
        a.abnormalFlag = false;
      }

      if (a.highlightDescription) highlightCount++;

      if (!latestRatingByStore.has(a.storeName)) {
        latestRatingByStore.set(a.storeName, { rating: a.overallRating || '良好', activity: a });
      }

      const storeKey = `${a.areaManagerName}-${a.storeName}`;
      const existing = expectedStayByStore.get(storeKey) || 0;
      if ((a.expectedStayMinutes || 0) > existing) {
        expectedStayByStore.set(storeKey, a.expectedStayMinutes || 0);
      }

      const reportTime = formatTaipeiReportTime(a.createdAt);

      // Compute Module Scores from categoryChecks
      if (a.categoryChecks) {
        Object.entries(a.categoryChecks).forEach(([key, val]) => {
          const mod = parseInt(key.split('-')[0]);
          if (mod >= 1 && mod <= 6 && val !== 'N/A') {
            moduleCounts[mod as keyof typeof moduleCounts]++;
            if (val === '合格') moduleScores[mod as keyof typeof moduleScores]++;
            if (val === '缺失' || val === '待改善') {
              subItemCounts[key] = (subItemCounts[key] || 0) + 1;
              if (!subItemStores[key]) subItemStores[key] = new Map();

              if (!subItemStores[key].has(a.storeName)) {
                subItemStores[key].set(a.storeName, { reportTime, recordId: a.recordId });
              }
            }
            if (val === '缺失') {
              const mapping = ['行銷檔期', '陳列損耗', '寵物專業', '人員服務', '環境設備', '經營數據'];
              const catName = mapping[mod - 1];
              issuesDistribution[catName as keyof typeof issuesDistribution]++;

              if (!issuesStores[catName].has(a.storeName)) {
                issuesStores[catName].set(a.storeName, { reasons: [], reportTime });
              }
              // Check if it's a known item, otherwise format legacy codes or use custom text
              let reasonText = ITEM_NAMES[key];
              if (!reasonText) {
                if (/^\d-\d+$/.test(key)) {
                  reasonText = `其他${catName}異常`;
                } else {
                  reasonText = key;
                }
              }
              issuesStores[catName].get(a.storeName)?.reasons.push(reasonText);
            }
          }
        });
      }
    });

    const expectedStay = Array.from(expectedStayByStore.values()).reduce((acc, curr) => acc + curr, 0);

    // Compute PDCA Rate
    let pdcaRate = -1;
    const validActionItems = actionItems.filter(ai => targetActivities.some(ta => ta.storeName === ai.storeName));
    if (validActionItems.length > 0) {
      const closed = validActionItems.filter(ai => ai.status === 'Closed').length;
      pdcaRate = Math.round((closed / validActionItems.length) * 100);
    }

    // Compute Radar Data
    const rData = [
      { subject: '行銷檔期', A: moduleCounts[1] ? Math.round((moduleScores[1] / moduleCounts[1]) * 100) : 0, fullMark: 100 },
      { subject: '陳列損耗', A: moduleCounts[2] ? Math.round((moduleScores[2] / moduleCounts[2]) * 100) : 0, fullMark: 100 },
      { subject: '寵物專業', A: moduleCounts[3] ? Math.round((moduleScores[3] / moduleCounts[3]) * 100) : 0, fullMark: 100 },
      { subject: '人員服務', A: moduleCounts[4] ? Math.round((moduleScores[4] / moduleCounts[4]) * 100) : 0, fullMark: 100 },
      { subject: '環境設備', A: moduleCounts[5] ? Math.round((moduleScores[5] / moduleCounts[5]) * 100) : 0, fullMark: 100 },
      { subject: '經營數據', A: moduleCounts[6] ? Math.round((moduleScores[6] / moduleCounts[6]) * 100) : 0, fullMark: 100 },
    ];

    // 依處別與所選區主管過濾應巡視門市，確保覆蓋率分母與未巡視清單 100% 連動
    const keyword = selectedDepartment === 'all' ? '' : selectedDepartment.replace('營業', '');
    const deptManagers = selectedDepartment === 'all'
      ? managers
      : managers.filter(m => m.department.includes(keyword) || m.department === selectedDepartment);
    const validRawManagers = selectedManager
      ? deptManagers.filter(
        m =>
          normalizeRegionName(m.region) === normalizeRegionName(selectedManager.region) ||
          m.areaManagerName === selectedManager.areaManagerName
      )
      : deptManagers;

    const allAssignedStoresList = Array.from(new Set(validRawManagers.map(m => m.storeName)));
    const assignedStoresNormalized = new Map(allAssignedStoresList.map(s => [normalizeStoreName(s), s]));
    const totalAssignedStores = allAssignedStoresList.length;

    // Only count visited stores that match an assigned store (fuzzily by ignoring trailing '店')
    const visitedStoresSet = new Set<string>();
    targetActivities.forEach(a => {
      const norm = normalizeStoreName(a.storeName);
      if (assignedStoresNormalized.has(norm)) {
        visitedStoresSet.add(assignedStoresNormalized.get(norm)!);
      }
    });

    const uniqueVisitedStoresInPeriod = visitedStoresSet.size;
    const coverageRate = totalAssignedStores > 0 ? Math.round((uniqueVisitedStoresInPeriod / totalAssignedStores) * 100) : 0;
    // Compute Pie Data
    const colors = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899'];
    const pData = Object.entries(issuesDistribution)
      .filter(([_, val]) => val > 0)
      .map(([name, value], idx) => ({
        name,
        value,
        color: colors[idx % colors.length],
        stores: Array.from(issuesStores[name].entries()).map(([storeName, data]) => ({
          name: storeName,
          reasons: data.reasons,
          reportTime: data.reportTime
        }))
      }));

    // Compute Risk Distribution
    let riskCounts = { '良好': 0, '需追蹤': 0, '需重點輔導': 0 };
    let riskStores: { [key: string]: { name: string; score: number; reportTime: string; reasons: string[] }[] } = { '良好': [], '需追蹤': [], '需重點輔導': [] };
    latestRatingByStore.forEach(({ rating, activity }, store) => {
      let score = 100;
      let totalChecks = 0;
      let passedChecks = 0;
      if (activity.categoryChecks) {
        Object.values(activity.categoryChecks).forEach(val => {
          if (val !== 'N/A') {
            totalChecks++;
            if (val === '合格') passedChecks++;
          }
        });
      }
      if (totalChecks > 0) {
        score = Math.round((passedChecks / totalChecks) * 100);
        // Cap score based on overall rating to avoid logical contradiction
        if ((rating === '需追蹤' || rating === '待追蹤') && score >= 80) {
          score = 79; // Force into yellow range
        } else if (rating === '需重點輔導' && score >= 60) {
          score = 59; // Force into red range
        }
      } else {
        if (rating === '良好') score = 90;
        else if (rating === '需追蹤' || rating === '待追蹤') score = 75;
        else if (rating === '需重點輔導') score = 50;
      }
      const reportTime = formatTaipeiReportTime(activity.createdAt);

      const reasons: string[] = [];
      if (activity.categoryChecks) {
        Object.entries(activity.categoryChecks).forEach(([key, val]) => {
          if (val === '缺失' || val === '待改善') {
            if (ITEM_NAMES[key]) {
              reasons.push(`${ITEM_NAMES[key]}`);
            } else {
              const text = /^\d-\d+$/.test(key) ? `其他異常` : key;
              reasons.push(`${text}`);
            }
          }
        });
      }
      if (reasons.length === 0) reasons.push(rating === '良好' ? '各項指標表現優異' : '綜合評估為異常');

      if (rating === '良好') { riskCounts['良好']++; riskStores['良好'].push({ name: store, score, reportTime, reasons }); }
      if (rating === '需追蹤' || rating === '待追蹤') { riskCounts['需追蹤']++; riskStores['需追蹤'].push({ name: store, score, reportTime, reasons }); }
      if (rating === '需重點輔導') { riskCounts['需重點輔導']++; riskStores['需重點輔導'].push({ name: store, score, reportTime, reasons }); }
    });
    const riskData = [
      { name: '🟢 良好', value: riskCounts['良好'], color: '#10B981', stores: riskStores['良好'] },
      { name: '🟡 需追蹤', value: riskCounts['需追蹤'], color: '#F59E0B', stores: riskStores['需追蹤'] },
      { name: '🔴 需重點輔導', value: riskCounts['需重點輔導'], color: '#EF4444', stores: riskStores['需重點輔導'] }
    ].filter(d => d.value > 0);

    // Compute Top Issues
    const topIssues = Object.entries(subItemCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([key, count]) => {
        const mod = parseInt(key.split('-')[0]);
        return {
          category: CATEGORY_NAMES[mod - 1] || '自訂',
          item: ITEM_NAMES[key] || (/^\d-\d+$/.test(key) ? `其他${CATEGORY_NAMES[mod - 1] || '模組'}異常` : key),
          count,
          stores: Array.from(subItemStores[key]?.entries() || []).map(([name, data]) => ({ name, reportTime: data.reportTime, recordId: data.recordId }))
        };
      });

    // Build store lists
    const redLightStoresList = Array.from(latestRatingByStore.entries())
      .filter(([_, data]) => data.rating === '需重點輔導')
      .map(([store, data]) => {
        const reasons: string[] = [];
        if (data.activity.categoryChecks) {
          Object.entries(data.activity.categoryChecks).forEach(([key, val]) => {
            if (val === '缺失' || val === '待改善') {
              if (ITEM_NAMES[key]) {
                reasons.push(`${ITEM_NAMES[key]} (${val})`);
              } else {
                const text = /^\d-\d+$/.test(key) ? `其他異常` : key;
                reasons.push(`${text} (${val})`);
              }
            }
          });
        }
        if (reasons.length === 0) reasons.push('綜合評估紅燈');

        const reportTime = formatTaipeiReportTime(data.activity.createdAt);
        return { store, reasons, reportTime, recordId: data.activity.recordId };
      });

    const periodStoreActivities = targetActivities.filter(
      a => !['總部行程', '會議行程', '特殊行程'].includes(a.actionType || '')
    );
    const visitStoresList = Array.from(new Set(periodStoreActivities.map(a => a.storeName)));

    // Group abnormal activities by store and take the latest one
    const latestAbnormalByStore = new Map<string, any>();
    targetActivities.forEach(a => {
      if (a.abnormalFlag) {
        if (!latestAbnormalByStore.has(a.storeName)) {
          latestAbnormalByStore.set(a.storeName, a);
        }
      }
    });

    const abnormalStoresList = Array.from(latestAbnormalByStore.entries()).map(([store, activity]) => {
      const reasons: string[] = [];
      if ((activity as any).coreChecks) {
        Object.entries((activity as any).coreChecks).forEach(([key, val]) => {
          if (val === '缺失' && ITEM_NAMES[key]) {
            reasons.push(`${ITEM_NAMES[key]} (${val})`);
          }
        });
      }
      if (activity.categoryChecks) {
        Object.entries(activity.categoryChecks).forEach(([key, val]) => {
          if (val === '缺失' || val === '待改善') {
            if (ITEM_NAMES[key]) {
              reasons.push(`${ITEM_NAMES[key]} (${val})`);
            } else {
              reasons.push(`${key} (${val})`);
            }
          }
        });
      }
      if (reasons.length === 0 && activity.immediateImprovement) {
        const lines = activity.immediateImprovement.split('\n').filter((line: string) => line.trim() && !line.includes('紀錄缺失項目'));
        for (const line of lines) {
          const sepIdx = line.indexOf('：') !== -1 ? line.indexOf('：') : line.indexOf(':');
          const hasSep = sepIdx !== -1;
          const title = hasSep ? line.substring(0, sepIdx).trim() : line;
          const content = hasSep ? line.substring(sepIdx + 1).trim() : '';
          const isNeutral = title.includes('姓名') || title.includes('簽名') || title.includes('反饋') || title.includes('店名');
          const isOk = hasSep ? (!content || content === '無' || content === '無缺失' || content === '正常') : (title === '無' || title === '無缺失' || title === '正常');
          if (!isNeutral && !isOk) {
            reasons.push(hasSep ? `${title}：${content}` : title);
          }
        }
      }
      if (reasons.length === 0) reasons.push('有異常事項待複查');

      const reportTime = formatTaipeiReportTime(activity.createdAt);
      const normStore = normalizeStoreName(store);
      const matchedMgr = managers.find(m => normalizeStoreName(m.storeName) === normStore);
      const region = normalizeRegionName(matchedMgr?.region || activity.region) || '未分區';
      const areaManagerName = matchedMgr?.areaManagerName || activity.areaManagerName || '';

      return {
        store,
        region,
        areaManagerName,
        reasons,
        reportTime,
        recordId: activity.recordId,
        pdcaResolved: !!(activity as any).pdcaResolved
      };
    });

    const visitedStoresList = Array.from(visitedStoresSet);
    const unvisitedStoresList = allAssignedStoresList.filter(s => !visitedStoresSet.has(s));

    const resolvedAbnormalStores = abnormalStoresList.filter(s => s.pdcaResolved).map(s => s.store);
    const closedPdcaStores = Array.from(new Set([
      ...validActionItems.filter(ai => ai.status === 'Closed').map(ai => ai.storeName),
      ...resolvedAbnormalStores
    ]));
    const unresolvedList = abnormalStoresList.filter(s => !s.pdcaResolved && !closedPdcaStores.includes(s.store));
    const openPdcaStores = Array.from(new Set([
      ...validActionItems.filter(ai => ai.status !== 'Closed').map(ai => ai.storeName),
      ...unresolvedList.map(s => s.store)
    ]));
    const totalPdcaStoresCount = closedPdcaStores.length + openPdcaStores.length;
    const computedPdcaRate = totalPdcaStoresCount > 0
      ? Math.round((closedPdcaStores.length / totalPdcaStoresCount) * 100)
      : pdcaRate;

    return {
      dynamicSummary: {
        totalVisits: periodStoreActivities.length,
        completedManagersCount: 0,
        pendingManagersCount: 0,
        visitedStoresCount: 0,
        abnormalIssuesCount: abnormalCount,
        improvementIssuesCount: 0,
        totalExpectedStayMinutes: expectedStay,
        highlightCount: highlightCount,
        coverageRate,
        pdcaRate: computedPdcaRate,
        redLightStores: redLightStoresList.length,
        assignedStoresCount: totalAssignedStores,
        uniqueVisitedStoresCount: uniqueVisitedStoresInPeriod,
        coverageStoresInfo: { visited: visitedStoresList, unvisited: unvisitedStoresList },
        pdcaStoresInfo: { closed: closedPdcaStores, open: openPdcaStores },
        redLightStoresList: redLightStoresList,
        visitStoresList: visitStoresList,
        abnormalStoresList: abnormalStoresList
      } as DashboardSummary,
      radarData: rData,
      pieData: pData,
      riskData,
      topIssues,
      unresolvedStores: unresolvedList
    };
  }, [targetActivities, actionItems, managers, selectedDepartment, selectedManager]);

  // NOTE: 將未結案門市依「區域」分組，提供各區主管與督導一眼掌握轄區數量與門市
  const groupedUnresolvedStores = useMemo(() => {
    const map = new Map<string, { region: string; areaManagerName: string; stores: typeof unresolvedStores }>();
    unresolvedStores.forEach(s => {
      const reg = s.region || '未分區';
      if (!map.has(reg)) {
        map.set(reg, {
          region: reg,
          areaManagerName: s.areaManagerName || '',
          stores: []
        });
      }
      const grp = map.get(reg)!;
      grp.stores.push(s);
      if (!grp.areaManagerName && s.areaManagerName) {
        grp.areaManagerName = s.areaManagerName;
      }
    });
    return Array.from(map.values()).sort((a, b) => compareRegion(a.region, b.region));
  }, [unresolvedStores]);

  /**
   * 點擊儀表板上的任一門市標籤，自動滾動定位並展開下方「即時巡店動態」中的該門市細節
   */
  const handleJumpToStore = (storeName: string, preferredRecordId?: string) => {
    const norm = (s: string) => (s || '').trim().replace(/店$/, '');
    const targetNorm = norm(storeName);

    let matched = preferredRecordId
      ? targetActivities.find(a => a.recordId === preferredRecordId)
      : targetActivities.find(a => norm(a.storeName) === targetNorm);

    if (!matched) {
      matched = preferredRecordId
        ? filteredActivities.find(a => a.recordId === preferredRecordId)
        : filteredActivities.find(a => norm(a.storeName) === targetNorm);
      if (matched && selectedManager) {
        setSelectedManager(null);
      }
    }

    if (!matched) {
      matched = preferredRecordId
        ? activities.find(a => a.recordId === preferredRecordId)
        : activities.find(a => norm(a.storeName) === targetNorm);
      if (matched) {
        if (selectedDepartment !== 'all') setSelectedDepartment('all');
        if (selectedManager) setSelectedManager(null);
      }
    }

    if (!matched) {
      matched = preferredRecordId
        ? allActivities.find(a => a.recordId === preferredRecordId)
        : allActivities.find(a => norm(a.storeName) === targetNorm);
      if (matched) {
        setTimeRange('all');
        if (selectedDepartment !== 'all') setSelectedDepartment('all');
        if (selectedManager) setSelectedManager(null);
      }
    }

    if (!matched) return;

    const targetId = matched.recordId;
    setActiveTab('dashboard');
    setFocusedRecord({ id: targetId, ts: Date.now() });

    setTimeout(() => {
      const el = document.getElementById(`activity-${targetId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('highlight-pulse');
        setTimeout(() => el.classList.remove('highlight-pulse'), 2500);
      }
    }, 150);
  };

  /**
   * 點擊區主管之「公務行程」或上方特殊行程膠囊時，自動定位至下方對應之行程紀錄卡片
   */
  const handleJumpToSchedule = (managerName: string, scheduleType?: string) => {
    const matchedMgrObj = uniqueManagers.find(
      m => m.areaManagerName === managerName || m.deputyManagerName === managerName
    );
    const validNames = new Set(
      [managerName, matchedMgrObj?.areaManagerName, matchedMgrObj?.deputyManagerName].filter(Boolean)
    );
    const isSch = (a: VisitRecord) =>
      ['總部行程', '會議行程', '特殊行程'].includes(a.actionType || '') &&
      validNames.has(a.areaManagerName) &&
      (!scheduleType || a.actionType === scheduleType);

    let matched = targetActivities.find(isSch);
    if (!matched) {
      matched = filteredActivities.find(isSch);
      if (matched && selectedManager) setSelectedManager(null);
    }
    if (!matched) {
      matched = activities.find(isSch);
      if (matched) {
        if (selectedDepartment !== 'all') setSelectedDepartment('all');
        if (selectedManager) setSelectedManager(null);
      }
    }
    if (!matched) return;

    const targetId = matched.recordId;
    setActiveTab('dashboard');
    setFocusedRecord({ id: targetId, ts: Date.now() });
    setTimeout(() => {
      const el = document.getElementById(`activity-${targetId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('highlight-pulse');
        setTimeout(() => el.classList.remove('highlight-pulse'), 2500);
      }
    }, 150);
  };

  /**
   * 點擊「區主管進度」上方之已完成／巡店中／公務行程數字卡時，同步連動動態牆篩選並平滑定位至畫面
   */
  const handleManagerStatusFilterSelect = (filter: ManagerStatusFilter, matchedManagers: Manager[]) => {
    if (filter === 'schedule') {
      setActivityWallFilter({ category: 'schedule', ts: Date.now() });
      const firstMgr = matchedManagers[0];
      if (firstMgr) {
        const schRecord = filteredActivities.find(
          a => ['總部行程', '會議行程', '特殊行程'].includes(a.actionType || '') && a.areaManagerName === firstMgr.areaManagerName
        );
        if (schRecord) {
          setTimeout(() => {
            const el = document.getElementById(`activity-${schRecord.recordId}`);
            if (el) {
              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              el.classList.add('highlight-pulse');
              setTimeout(() => el.classList.remove('highlight-pulse'), 2200);
            }
          }, 120);
        }
      }
    } else if (filter === 'completed' || filter === 'visiting') {
      setActivityWallFilter({ category: 'store', ts: Date.now() });
      const firstMgr = matchedManagers[0];
      if (firstMgr && firstMgr.visitedStores && firstMgr.visitedStores.length > 0) {
        setTimeout(() => {
          const wallEl = document.getElementById('section-activity-wall');
          if (wallEl && window.innerWidth < 768) {
            wallEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }, 120);
      }
    } else {
      setActivityWallFilter({ category: 'all', ts: Date.now() });
    }
  };

  const handleGoHome = () => {
    const homeTab = user?.role === 'beauty_director' ? 'beauty' : 'dashboard';
    setActiveTab(homeTab);
    setSelectedManager(null);
    setActivityWallFilter(null);
    setFocusedRecord(null);
    navigate(homeTab === 'beauty' ? '/dashboard?view=beauty' : '/dashboard', { replace: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-[#f4f6f9] pb-24 md:pb-10">
      <HeaderBar
        selectedDepartment={selectedDepartment}
        onDepartmentChange={setSelectedDepartment}
        timeRange={timeRange}
        onTimeRangeChange={handleTimeRangeChange}
        onGoHome={handleGoHome}
        hideMobileTimeSelect={activeTab === 'dashboard'}
      />

      <div className="max-w-[1440px] mx-auto px-3 sm:px-5 lg:px-6">
        {/* Tab Bar（平板端保留 44px 舒適觸控高度與流暢橫滑） */}
        <div className="flex items-center justify-between mb-3.5 border-b border-gray-200 gap-2">
          <div className="flex gap-1 md:gap-1.5 min-w-0 overflow-x-auto no-scrollbar snap-x">
            {(user?.role === 'beauty_director'
              ? [
                { id: 'beauty', label: '🌸 我的美容巡店看板' },
                { id: 'planned', label: '📅 美容總監預排行程' },
                { id: 'expense', label: '🚗 個人車資與零用金黏存單' },
                { id: 'org_map', label: '轄屬處別組織架構' },
              ]
              : [
                { id: 'dashboard', label: '即時動態牆' },
                {
                  id: 'planned',
                  label:
                    user?.role === 'admin'
                      ? '📅 預排行程（區經理／美容總監）'
                      : '📅 區經理預排行程',
                },
                { id: 'beauty', label: '🌸 美容住宿專項' },
                { id: 'route_map', label: '🗺️ 巡店路徑地圖與最佳化' },
                {
                  id: 'expense',
                  label:
                    user?.role === 'admin'
                      ? '🚗 巡店車資與黏存單（全區）'
                      : '🚗 個人車資與零用金黏存單',
                },
                { id: 'org_map', label: '組織架構配置' },
              ]
            ).map(tab => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as 'dashboard' | 'beauty' | 'planned' | 'route_map' | 'expense' | 'org_map')}
                className="min-h-[42px] md:min-h-[44px] px-3 py-2.5 sm:px-4 sm:py-2.5 text-xs sm:text-[0.88rem] whitespace-nowrap cursor-pointer transition-all"
                style={{
                  fontWeight: activeTab === tab.id || (tab.id === 'route_map' && activeTab === 'map') ? 700 : 500,
                  background: 'none',
                  border: 'none',
                  borderBottom: activeTab === tab.id || (tab.id === 'route_map' && activeTab === 'map')
                    ? '2px solid #2563eb'
                    : '2px solid transparent',
                  color: activeTab === tab.id || (tab.id === 'route_map' && activeTab === 'map')
                    ? '#2563eb'
                    : '#9ca3af',
                  marginBottom: '-1px',
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Refresh Button & Updated Timestamp */}
          <div className="flex items-center gap-2 mb-1.5 shrink-0">
            {lastUpdatedAt && (
              <span className="text-[11px] text-gray-400 font-medium hidden sm:inline whitespace-nowrap">
                更新於 {lastUpdatedAt}
              </span>
            )}
            <button
              onClick={() => fetchData(true)}
              disabled={isRefreshing}
              className="flex items-center gap-1.5 px-2.5 py-1.5 sm:px-3.5 sm:py-1.5 rounded-lg text-xs font-semibold shrink-0 whitespace-nowrap"
              style={{
                background: '#f9fafb',
                color: isRefreshing ? '#d1d5db' : '#6b7280',
                border: '1px solid #e5e7eb',
                cursor: isRefreshing ? 'not-allowed' : 'pointer',
                transition: 'all 0.15s',
              }}
            >
              <RefreshCw size={13} style={{ animation: isRefreshing ? 'spin 1s linear infinite' : 'none' }} />
              {isRefreshing ? '更新中...' : '立即更新'}
            </button>
          </div>
        </div>

        {/* 僅在「巡店與異常戰情儀表板」分頁顯示全域時間篩選列，避免與地圖／車資分頁的單日選擇器重複混淆 */}
        {activeTab === 'dashboard' && (
          <div className="mb-3.5 sm:mb-4 bg-white border border-gray-200 rounded-2xl p-2.5 sm:p-3.5 shadow-2xs flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
            {/* 左側：今日 / 本週 / 上週 / 本月 / 自選日期 / 所有紀錄 快速切換（手機單行橫滑省高度） */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar flex-nowrap sm:flex-wrap w-full sm:w-auto pb-0.5 sm:pb-0">
              {([
                { id: 'day', label: '今日' },
                { id: 'week', label: '本週' },
                { id: 'last_week', label: '上週' },
                { id: 'month', label: '本月' },
                { id: 'custom', label: '📅 自選日期' },
                { id: 'all', label: '所有紀錄' },
              ] as const).map(opt => {
                const active = timeRange === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleTimeRangeChange(opt.id)}
                    className={`shrink-0 whitespace-nowrap min-h-[36px] px-3 sm:px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all active:scale-95 cursor-pointer border ${active
                      ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                      : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-blue-50 hover:text-blue-600 hover:border-blue-200'
                      }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* 右側：日期選擇器（支援單日快速前後切換、本週前後週切換、或自訂起迄日期） */}
            <div className="flex items-center justify-between sm:justify-start gap-1.5 sm:gap-2 flex-wrap w-full sm:w-auto">
              <button
                type="button"
                onClick={() => {
                  if (timeRange === 'week' || timeRange === 'last_week') {
                    const prevW = getTaipeiWeekBounds(customStartDate || getTaipeiTodayStr(), -1);
                    setCustomStartDate(prevW.start);
                    setCustomEndDate(prevW.end);
                    setTimeRange('custom');
                  } else {
                    const prevDay = shiftDateStr(customStartDate || getTaipeiTodayStr(), -1);
                    setCustomStartDate(prevDay);
                    setCustomEndDate(prevDay);
                    setTimeRange('day');
                  }
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors cursor-pointer"
                title={timeRange === 'week' || timeRange === 'last_week' ? '切換至前一週' : '切換至前一天'}
              >
                ◀ {timeRange === 'week' || timeRange === 'last_week' ? '前一週' : '前一日'}
              </button>

              <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-200 rounded-xl px-2.5 py-1">
                <span className="text-[11px] font-bold text-gray-500">日期：</span>
                <input
                  type="date"
                  value={customStartDate}
                  onChange={e => {
                    const val = e.target.value;
                    if (!val) return;
                    setCustomStartDate(val);
                    if (timeRange === 'day') {
                      setCustomEndDate(val);
                    } else if (timeRange === 'week') {
                      const w = getTaipeiWeekBounds(val, 0);
                      setCustomStartDate(w.start);
                      setCustomEndDate(w.end);
                    } else {
                      if (val > customEndDate) setCustomEndDate(val);
                      setTimeRange('custom');
                    }
                  }}
                  className="text-xs font-semibold text-gray-800 bg-transparent outline-none cursor-pointer"
                />
                {(timeRange === 'week' || timeRange === 'last_week' || timeRange === 'month' || timeRange === 'custom') && (
                  <>
                    <span className="text-xs text-gray-400 font-bold">～</span>
                    <input
                      type="date"
                      value={customEndDate}
                      onChange={e => {
                        const val = e.target.value;
                        if (!val) return;
                        setCustomEndDate(val);
                        if (val < customStartDate) setCustomStartDate(val);
                        setTimeRange('custom');
                      }}
                      className="text-xs font-semibold text-gray-800 bg-transparent outline-none cursor-pointer"
                    />
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  if (timeRange === 'week' || timeRange === 'last_week') {
                    const nextW = getTaipeiWeekBounds(customStartDate || getTaipeiTodayStr(), 1);
                    setCustomStartDate(nextW.start);
                    setCustomEndDate(nextW.end);
                    setTimeRange('custom');
                  } else {
                    const nextDay = shiftDateStr(customStartDate || getTaipeiTodayStr(), 1);
                    setCustomStartDate(nextDay);
                    setCustomEndDate(nextDay);
                    setTimeRange('day');
                  }
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors cursor-pointer"
                title={timeRange === 'week' || timeRange === 'last_week' ? '切換至下一週' : '切換至後一天'}
              >
                {timeRange === 'week' || timeRange === 'last_week' ? '下一週' : '後一日'} ▶
              </button>

              {customStartDate !== getTaipeiTodayStr() && timeRange === 'day' && (
                <button
                  type="button"
                  onClick={() => handleTimeRangeChange('day')}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 cursor-pointer"
                >
                  回到今日
                </button>
              )}
            </div>
          </div>
        )}

        {loading ? (
          <DashboardSkeleton />
        ) : (
          <>
            {/* 當日活動內容／公務行程 狀態與新增修改快速操作列 ＋ 右側「今日排休人員」專區框（10~12.9 吋平板橫向 >= 1024px 即左右並排） */}
            <div id="section-schedule" className="mb-4 sm:mb-5 bg-white border border-indigo-100 rounded-2xl p-3 sm:p-4 shadow-xs flex flex-col lg:flex-row lg:items-stretch gap-3">
              {/* 左側：操作按鈕與今日特殊行程 */}
              <div className="flex-1 min-w-0 flex flex-col gap-2.5 sm:gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 bg-indigo-50 text-indigo-700 border border-indigo-200 px-3 py-1 rounded-full text-xs font-extrabold">
                      📅 區主管當日活動內容／行程管理
                    </span>
                    <span className="text-xs text-gray-500 font-medium hidden sm:inline">
                      可隨時新增當日活動內容（總部／會議／特殊任務），或點選「修改當日活動內容」調整已填寫之行程與補充說明
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full sm:w-auto">
                    <button
                      type="button"
                      onClick={() => setActiveTab('planned')}
                      className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-gradient-to-r from-blue-600 to-indigo-600 text-white hover:from-blue-700 hover:to-indigo-700 transition-all cursor-pointer flex items-center justify-center gap-1 shadow-xs whitespace-nowrap"
                    >
                      <span>🗓️ 預排行程表</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openCreateActivityModal(undefined, '總部行程')}
                      className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-indigo-600 text-white hover:bg-indigo-700 transition-all cursor-pointer flex items-center justify-center gap-1 shadow-xs whitespace-nowrap"
                    >
                      <span>➕ 新增當日活動內容</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditActivityModal()}
                      className="px-3 py-1.5 rounded-xl text-xs font-extrabold border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-500 hover:text-white hover:border-amber-500 transition-all cursor-pointer flex items-center justify-center gap-1 shadow-2xs whitespace-nowrap"
                    >
                      <span>✏️ 修改當日活動內容</span>
                    </button>
                    <div className="hidden md:block h-4 w-px bg-gray-200 mx-0.5" />
                    {(['總部行程', '會議行程', '特殊行程', '排休/休假'] as const).map(sType => (
                      <button
                        key={sType}
                        type="button"
                        onClick={() => openCreateActivityModal(undefined, sType)}
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer flex items-center justify-center gap-1 shadow-2xs whitespace-nowrap ${sType === '排休/休假'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-600 hover:text-white hover:border-emerald-600'
                          : 'border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-600 hover:text-white hover:border-indigo-600'
                          }`}
                      >
                        <span>
                          {sType === '總部行程'
                            ? '🏢'
                            : sType === '會議行程'
                              ? '📅'
                              : sType === '特殊行程'
                                ? '⭐'
                                : '🌴'}
                        </span>
                        <span>+ {sType}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* 顯示今日已登記特殊行程之區主管清單（點擊自動定位至下方行程明細，或點選修改） */}
                {filteredManagers.some(m => m.todaySchedules && m.todaySchedules.length > 0) && (
                  <div className="pt-2.5 border-t border-gray-100 flex flex-wrap gap-2">
                    {filteredManagers
                      .filter(m => m.todaySchedules && m.todaySchedules.length > 0)
                      .map(m =>
                        (m.todaySchedules || []).map((sch, sIdx) => {
                          const matchedRecord = sch.recordId
                            ? allActivities.find(a => a.recordId === sch.recordId)
                            : allActivities.find(
                              a => a.areaManagerName === m.areaManagerName && a.actionType === sch.type
                            );
                          const canEditThis =
                            user?.role === 'admin' ||
                            user?.name === m.areaManagerName ||
                            user?.name === m.deputyManagerName ||
                            (matchedRecord ? canEditActivityRecord(matchedRecord) : false);
                          return (
                            <div
                              key={`${m.areaManagerName}-${sch.recordId || sIdx}`}
                              className="inline-flex items-center gap-1.5 bg-gradient-to-r from-indigo-50 to-purple-50 border border-indigo-200 px-2.5 py-1.5 rounded-xl text-xs shadow-2xs"
                            >
                              <button
                                type="button"
                                onClick={() => handleJumpToSchedule(m.areaManagerName, sch.type)}
                                className="inline-flex items-center gap-1.5 text-left cursor-pointer hover:opacity-85"
                                title="點擊自動移至下方公務行程紀錄細節"
                              >
                                <span className="font-extrabold text-indigo-900">
                                  {sch.type === '總部行程' ? '🏢' : sch.type === '會議行程' ? '📅' : '⭐'} {m.areaManagerName}（{m.region}）
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white font-bold text-[11px]">
                                  {sch.type}
                                </span>
                                <span className="text-gray-700 font-semibold">
                                  {sch.note}
                                </span>
                                <span className="text-indigo-600 font-extrabold text-[11px]">➔</span>
                              </button>
                              {canEditThis && (
                                <button
                                  type="button"
                                  onClick={() => openEditActivityModal(matchedRecord, m.areaManagerName)}
                                  className="ml-1 px-2 py-0.5 rounded-lg bg-white hover:bg-amber-500 text-indigo-700 hover:text-white border border-indigo-200 hover:border-amber-500 font-extrabold text-[11px] transition-colors cursor-pointer shrink-0"
                                  title="修改此筆當日活動內容"
                                >
                                  ✏️ 修改
                                </button>
                              )}
                            </div>
                          );
                        })
                      )}
                  </div>
                )}
              </div>

              {/* 右側空白處專屬資訊框：今日排休人員一覽 */}
              <div className="lg:w-[290px] xl:w-[330px] 2xl:w-[360px] shrink-0 rounded-xl border border-emerald-200 bg-gradient-to-br from-emerald-50/85 via-teal-50/50 to-white p-3 flex flex-col justify-between gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-sm leading-none">🌴</span>
                    <span className="text-xs font-extrabold text-emerald-900 truncate">
                      今日排休人員
                    </span>
                    <span className="text-[10px] font-bold text-emerald-700/80 bg-white/80 border border-emerald-200/80 px-1.5 py-0.5 rounded-md">
                      {getTaipeiTodayStr().slice(5).replace('-', '/')}
                    </span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-black shrink-0 ${todayLeavePeople.length > 0
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-200/80 text-slate-600'
                      }`}
                  >
                    {todayLeavePeople.length > 0 ? `共 ${todayLeavePeople.length} 位` : '0 位'}
                  </span>
                </div>

                {todayLeavePeople.length === 0 ? (
                  <div className="rounded-lg bg-white/80 border border-dashed border-emerald-200 px-2.5 py-2 text-xs text-slate-400 font-semibold">
                    目前無排休
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-[112px] overflow-y-auto pr-0.5">
                    {todayLeavePeople.map(person => {
                      const canEditAct =
                        person.activityRecord &&
                        (user?.role === 'admin' || canEditActivityRecord(person.activityRecord));
                      return (
                        <button
                          key={person.personName}
                          type="button"
                          onClick={() => {
                            if (canEditAct && person.activityRecord) {
                              openEditActivityModal(person.activityRecord, person.personName);
                            } else {
                              setActiveTab('planned');
                            }
                          }}
                          title={
                            canEditAct
                              ? `${person.personName}｜${person.note}（點擊可修改）`
                              : `${person.personName}｜${person.note}（點擊前往預排行程表查看）`
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white hover:bg-emerald-100/70 border border-emerald-200/90 text-xs shadow-2xs transition-colors cursor-pointer text-left max-w-full"
                        >
                          <span className="font-extrabold text-emerald-950 shrink-0">
                            {person.personRole === 'beauty_director' ? '🌸' : '👔'} {person.personName}
                          </span>
                          {person.region && (
                            <span className="text-[10px] font-bold text-emerald-700/85 shrink-0">
                              ({person.region})
                            </span>
                          )}
                          {person.timeSlot && person.timeSlot !== '全天' && (
                            <span className="text-[10px] font-extrabold px-1 py-0.2 rounded bg-amber-100 text-amber-800 shrink-0">
                              {person.timeSlot}
                            </span>
                          )}
                          <span className="text-[11px] font-semibold text-slate-600 truncate max-w-[110px]">
                            {person.note}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* 當日活動內容 新增／修改雙模式彈窗（按需懶載入） */}
            {scheduleModalOpen && (
              <Suspense fallback={null}>
                <ActivityScheduleModal
                  isOpen={scheduleModalOpen}
                  onClose={() => setScheduleModalOpen(false)}
                  mode={scheduleModalMode}
                  onModeChange={setScheduleModalMode}
                  initialRecord={scheduleModalInitialRecord}
                  initialPresetType={scheduleModalPresetType}
                  targetManagerName={scheduleModalManager}
                  onManagerChange={setScheduleModalManager}
                  managers={uniqueManagers}
                  allActivities={allActivities}
                  isAdmin={user?.role === 'admin'}
                  currentUserName={user?.name}
                  onSuccess={async () => {
                    await fetchData(true);
                  }}
                  canEditRecord={canEditActivityRecord}
                />
              </Suspense>
            )}

            {/* Unresolved Issues Reminder Banner (依區域清晰劃分數量與門市) */}
            {unresolvedStores.length > 0 && (
              <div id="section-unresolved" className="mb-6 bg-gradient-to-r from-red-500 via-rose-500 to-red-600 rounded-2xl p-1 shadow-lg animate-in slide-in-from-top-4 fade-in duration-500">
                <div className="bg-white/10 backdrop-blur-md rounded-xl p-4 sm:p-5 text-white flex flex-col gap-4">
                  {/* 頂部標題與統計列 */}
                  <div className="flex items-start sm:items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-3">
                      <div className="bg-white/20 p-2 rounded-xl shrink-0 shadow-sm">
                        <AlertTriangle size={22} className="text-white animate-pulse" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="font-extrabold text-lg tracking-wide text-white">未結案提醒</h3>
                          <span className="bg-white text-rose-700 px-2.5 py-0.5 rounded-full text-xs font-black shadow-sm">
                            共 {unresolvedStores.length} 間門市待追蹤
                          </span>
                          <span className="bg-black/20 text-white/95 px-2.5 py-0.5 rounded-full text-xs font-semibold border border-white/20">
                            涵蓋 {groupedUnresolvedStores.length} 個區域
                          </span>
                        </div>
                        <p className="text-red-50 text-xs sm:text-sm font-medium opacity-90 mt-0.5">
                          以下門市巡檢發現缺失且尚未完成 PDCA 結案，已依區域劃分如下，請點選門市進行複查或結案：
                        </p>
                      </div>
                    </div>

                    {/* 區域數量快速摘要膠囊列（點選直接定位至該區域卡片） */}
                    <div className="flex items-center flex-wrap gap-1.5">
                      {groupedUnresolvedStores.map(g => (
                        <button
                          key={g.region}
                          type="button"
                          onClick={() => {
                            if (g.stores.length === 1) {
                              setResolvingStore(g.stores[0]);
                            } else {
                              const el = document.getElementById(`unresolved-region-${g.region}`);
                              if (el) {
                                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              }
                            }
                          }}
                          className="text-xs bg-black/25 hover:bg-black/40 text-white px-2.5 py-1 rounded-lg border border-white/25 font-bold flex items-center gap-1 shadow-sm cursor-pointer transition-colors"
                          title={`點擊定位至「${g.region}」待結案門市`}
                        >
                          <span className="text-amber-300">●</span> {g.region}：{g.stores.length} 店 ➔
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 依區域分組卡片 (清楚劃分各區、數量、負責主管與待處理門市) */}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 mt-1">
                    {groupedUnresolvedStores.map(group => (
                      <div
                        key={group.region}
                        id={`unresolved-region-${group.region}`}
                        className="bg-white/15 hover:bg-white/20 border border-white/25 rounded-xl p-3.5 flex flex-col justify-between gap-3 transition-all shadow-sm"
                      >
                        {/* 區域標題與負責主管 */}
                        <div className="flex items-center justify-between pb-2 border-b border-white/20">
                          <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-amber-300 shadow-sm" />
                            <span className="font-extrabold text-sm sm:text-base text-white tracking-wide">
                              {group.region}
                            </span>
                            {group.areaManagerName && (
                              <span className="text-xs bg-white/25 text-white px-2 py-0.5 rounded-md font-semibold">
                                主管：{group.areaManagerName}
                              </span>
                            )}
                          </div>
                          <span className="text-xs bg-red-600/80 text-white px-2 py-0.5 rounded-full font-bold border border-red-300/40">
                            {group.stores.length} 間待結案
                          </span>
                        </div>

                        {/* 該區域待結案門市按鈕 */}
                        <div className="flex flex-wrap gap-2">
                          {group.stores.map(s => (
                            <button
                              key={s.store}
                              type="button"
                              onClick={() => setResolvingStore(s)}
                              className="w-full sm:w-auto bg-white hover:bg-rose-50 text-rose-700 active:scale-95 transition-all px-3 py-2 rounded-xl text-xs sm:text-sm font-bold shadow-md flex items-center justify-between sm:justify-start gap-2 cursor-pointer border border-white/90 hover:shadow-lg"
                            >
                              <span className="flex items-center gap-1">
                                <span className="text-rose-500">📍</span>
                                <span>{s.store}</span>
                              </span>
                              <span className="text-[11px] bg-rose-100 text-rose-700 px-2 py-0.5 rounded-full font-black">
                                點選處理 ➔
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* 未結案門市追蹤與結案彈窗（按需懶載入） */}
            {resolvingStore && (
              <Suspense fallback={null}>
                <UnresolvedStoreModal
                  storeInfo={resolvingStore}
                  onClose={() => setResolvingStore(null)}
                  onNavigateAudit={storeName => navigate(`/audit?store=${encodeURIComponent(storeName)}`)}
                  onResolveStore={handleResolveStorePdca}
                  onJumpToStore={handleJumpToStore}
                  isSubmittingResolve={isSubmittingResolve}
                />
              </Suspense>
            )}

            {activeTab === 'dashboard' ? (
              <>
                <div id="section-kpi">
                  {(() => {
                    const fmtShort = (d: string) => d ? d.slice(5).replace('-', '/') : '';
                    const todayStr = getTaipeiTodayStr();
                    let timeRangeText = '全部';
                    if (timeRange === 'day') {
                      timeRangeText = customStartDate === todayStr ? '今日' : `${fmtShort(customStartDate)}`;
                    } else if (timeRange === 'week') {
                      timeRangeText = `本週 ${fmtShort(customStartDate)}~${fmtShort(customEndDate)}`;
                    } else if (timeRange === 'last_week') {
                      timeRangeText = `上週 ${fmtShort(customStartDate)}~${fmtShort(customEndDate)}`;
                    } else if (timeRange === 'month') {
                      timeRangeText = '本月';
                    } else if (timeRange === 'custom') {
                      timeRangeText = customStartDate === customEndDate
                        ? `${fmtShort(customStartDate)}`
                        : `${fmtShort(customStartDate)}~${fmtShort(customEndDate)}`;
                    }
                    const scopeLabel = selectedManager
                      ? `${selectedManager.region} · ${selectedManager.areaManagerName}`
                      : selectedDepartment === 'all'
                        ? '全區'
                        : selectedDepartment;
                    const fullRegionLabel = `${scopeLabel} (${timeRangeText})`;
                    return <SummaryCards summary={dynamicSummary} managers={managers} regionLabel={fullRegionLabel} periodLabel={timeRangeText} onStoreSelect={handleJumpToStore} />;
                  })()}
                </div>

                {/* 獨立區塊：長官速覽每一位區經理與美容總監「今日／明日預排行程」與到店達成燈號 */}
                <Suspense fallback={null}>
                  <ExecutivePlannedOverview
                    managers={managers}
                    allActivities={allActivities}
                    initialSchedules={twoWeekPlannedSchedules}
                    hasPreloadedSchedules={hasPreloadedPlannedSchedules}
                    onOpenFullPlanner={personName => {
                      setPlannedFocusPerson(personName ? { name: personName, ts: Date.now() } : null);
                      setActiveTab('planned');
                      if (!personName) {
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }
                    }}
                  />
                </Suspense>

                {/* 巡店週期預警：自動偵測超過指定天數未實地巡視的門市（獨立懶載入） */}
                <Suspense fallback={null}>
                  <OverdueStoresBanner
                    managers={managers}
                    allActivities={allActivities}
                    selectedDepartment={selectedDepartment}
                    selectedManager={selectedManager}
                    onNavigateAudit={storeName => navigate(`/audit?store=${encodeURIComponent(storeName)}`)}
                  />
                </Suspense>

                {/* 巡店車資與零用金報銷速覽橫幅（管理員看全區，區主管僅看自己本人） */}
                {adminExpenseReport && (
                  <Suspense fallback={null}>
                    <AdminExpenseBanner
                      report={adminExpenseReport}
                      isManager={user?.role === 'manager'}
                      onOpenExpenseTab={() => setActiveTab('expense')}
                    />
                  </Suspense>
                )}

                {/* Charts Row（獨立懶載入 Recharts 區塊） */}
                <Suspense fallback={<ChartsLoadingSkeleton />}>
                  <DashboardChartsSection
                    radarData={radarData}
                    riskData={riskData}
                    pieData={pieData}
                    managers={managers}
                    onStoreSelect={handleJumpToStore}
                  />
                </Suspense>

                {/* Executive Summary */}
                {!selectedManager && (
                  <ExecutiveSummary
                    activities={filteredActivities}
                    summary={dynamicSummary}
                    timeRange={timeRange}
                    topIssues={topIssues}
                    radarData={radarData}
                  />
                )}

                {/* Main Content: Manager List + Activity Wall（平板直向 < 1024px 上下寬敞排布，平板橫向與電腦 >= 1024px 左右雙欄） */}
                <div className="flex flex-col lg:flex-row gap-4 lg:gap-5 xl:gap-6 items-stretch lg:items-start">
                  <ManagerList
                    managers={filteredManagers}
                    selectedManager={selectedManager}
                    onSelect={setSelectedManager}
                    onStoreSelect={handleJumpToStore}
                    onScheduleSelect={handleJumpToSchedule}
                    onStatusFilterSelect={handleManagerStatusFilterSelect}
                    onOpenExpenseTab={() => setActiveTab('expense')}
                    onOpenRouteMap={mgrName => {
                      if (mgrName) setRouteMapInitialManager(mgrName);
                      setActiveTab('route_map');
                    }}
                    onAddSchedule={mgrName => openCreateActivityModal(mgrName, '總部行程')}
                    onEditSchedule={(mgrName, recordId) => {
                      const matched = recordId
                        ? allActivities.find(a => a.recordId === recordId)
                        : undefined;
                      openEditActivityModal(matched, mgrName);
                    }}
                    timeRangeLabel={
                      timeRange === 'day'
                        ? (customStartDate === getTaipeiTodayStr() ? '今日' : customStartDate.slice(5).replace('-', '/'))
                        : timeRange === 'week'
                          ? '本週'
                          : timeRange === 'last_week'
                            ? '上週'
                            : timeRange === 'month'
                              ? '本月'
                              : timeRange === 'custom'
                                ? (customStartDate === customEndDate
                                  ? customStartDate.slice(5).replace('-', '/')
                                  : `${customStartDate.slice(5).replace('-', '/')}~${customEndDate.slice(5).replace('-', '/')}`)
                                : '累計'
                    }
                  />
                  <main style={{ flex: 1, width: '100%', minWidth: 0 }}>
                    <div id="section-top-issues">
                      <TopIssuesList
                        issues={topIssues}
                        managers={managers}
                        onStoreClick={(recordId, storeName) => {
                          handleJumpToStore(storeName, recordId);
                        }}
                      />
                    </div>
                    <div style={{ marginTop: '24px' }}>
                      <ActivityWall
                        activities={targetActivities}
                        actionItems={actionItems}
                        focusedRecord={focusedRecord}
                        externalFilter={activityWallFilter}
                        canEditActivity={canEditActivityRecord}
                        onEditActivity={activity => openEditActivityModal(activity)}
                        onRefreshData={() => fetchData(true)}
                      />
                    </div>
                  </main>
                </div>
              </>
            ) : activeTab === 'planned' ? (
              <Suspense fallback={<TabLoadingFallback />}>
                <PlannedSchedulePanel
                  managers={managers}
                  allActivities={allActivities}
                  initialTwoWeekSchedules={hasPreloadedPlannedSchedules ? twoWeekPlannedSchedules : undefined}
                  focusPerson={plannedFocusPerson}
                  onSchedulesMutated={refreshTwoWeekPlannedSchedules}
                />
              </Suspense>
            ) : activeTab === 'beauty' ? (
              <Suspense fallback={<TabLoadingFallback />}>
                <BeautyDashboardPanel
                  allActivities={allActivities}
                  actionItems={actionItems}
                  canEditActivity={canEditActivityRecord}
                  onEditActivity={activity => openEditActivityModal(activity)}
                  onRefreshData={() => fetchData(true)}
                />
              </Suspense>
            ) : activeTab === 'expense' ? (
              <Suspense fallback={<TabLoadingFallback />}>
                <MileageExpensePanel
                  allActivities={allActivities}
                  periodActivities={activities}
                  managers={managers}
                  selectedDepartment={selectedDepartment}
                  initialDateStr={customStartDate || getTaipeiTodayStr()}
                  onStoreSelect={(storeName, recordId) => {
                    setActiveTab('dashboard');
                    setTimeout(() => handleJumpToStore(storeName, recordId), 80);
                  }}
                  onOpenRouteMap={(managerName, dateStr) => {
                    if (managerName) setRouteMapInitialManager(managerName);
                    if (dateStr) setRouteMapInitialDate(dateStr);
                    setActiveTab('route_map');
                  }}
                />
              </Suspense>
            ) : activeTab === 'route_map' || activeTab === 'map' ? (
              <Suspense fallback={<TabLoadingFallback />}>
                <AuditRouteMapPanel
                  allActivities={allActivities}
                  managers={managers}
                  selectedDepartment={selectedDepartment}
                  initialDateStr={routeMapInitialDate || customStartDate || getTaipeiTodayStr()}
                  initialManagerName={routeMapInitialManager}
                  onJumpToActivity={(storeName, recordId) => {
                    setActiveTab('dashboard');
                    setTimeout(() => handleJumpToStore(storeName, recordId), 80);
                  }}
                />
              </Suspense>
            ) : (
              <Suspense fallback={<TabLoadingFallback />}>
                <OrganizationMap managers={managers} />
              </Suspense>
            )}
          </>
        )}
      </div>

      {/* 長頁面快速回到頂部懸浮按鈕（手機端上移避開底部導覽列） */}
      {showBackToTop && (
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          className="fixed bottom-24 md:bottom-5 right-4 z-30 flex items-center gap-1.5 px-3.5 py-2.5 rounded-full bg-slate-900/90 hover:bg-slate-900 active:scale-95 text-white text-xs font-extrabold shadow-lg border border-slate-700/60 backdrop-blur-xs transition-all cursor-pointer"
          style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
          title="回到頁面頂部"
          aria-label="回到頂部"
        >
          <ArrowUp size={14} />
          <span>回到頂部</span>
        </button>
      )}

      {/* 手機端專屬底部快捷導覽列 */}
      <MobileBottomNav
        activeTab={activeTab}
        userRole={user?.role}
        isRefreshing={isRefreshing}
        onSelectTab={setActiveTab}
        onGoHome={handleGoHome}
        onRefresh={() => fetchData(true)}
        onCreateSchedule={() => openCreateActivityModal(undefined, '總部行程')}
      />
    </div>
  );
};
