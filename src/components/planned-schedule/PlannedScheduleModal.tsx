import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Clock, Trash2, X } from 'lucide-react';
import { API_BASE_URL, getAuthHeaders } from '../../api/api';
import { storeRegions } from '../../data/storeRegions';
import { isStoreInBeautyDirectorScope } from '../../data/beautyAuditConfig';
import { normalizeStoreName } from '../../utils/store-region';
import { shiftDateStr } from '../../utils/time-utils';
import {
  BEAUTY_SCHEDULE_TYPES,
  MANAGER_SCHEDULE_TYPES,
  TIME_SLOTS,
  type PlannedScheduleItem,
  type RosterPerson,
} from './schedule-types';

export interface ScheduleModalRequest {
  mode: 'create' | 'edit';
  editingItem?: PlannedScheduleItem | null;
  person?: RosterPerson;
  dateStr?: string;
  presetType?: string;
}

interface PlannedScheduleModalProps {
  request: ScheduleModalRequest | null;
  allSelectablePeople: RosterPerson[];
  schedules: PlannedScheduleItem[];
  todayStr: string;
  defaultDateStr: string;
  isAdmin: boolean;
  userDepartment?: string;
  onClose: () => void;
  onMutationSuccess: (message: string) => Promise<void>;
}

/**
 * 新增／編輯預排行程彈窗（獨立維護表單狀態，避免輸入或勾選門市時觸發背後整張週曆重繪）
 */
export const PlannedScheduleModal: React.FC<PlannedScheduleModalProps> = ({
  request,
  allSelectablePeople,
  schedules,
  todayStr,
  defaultDateStr,
  isAdmin,
  userDepartment,
  onClose,
  onMutationSuccess,
}) => {
  const isOpen = request !== null;
  const editingItem = request?.mode === 'edit' ? (request.editingItem ?? null) : null;

  const [formPersonName, setFormPersonName] = useState<string>('');
  const [formPersonRole, setFormPersonRole] = useState<'manager' | 'beauty_director'>('manager');
  const [formDate, setFormDate] = useState<string>(todayStr);
  const [formTimeSlot, setFormTimeSlot] = useState<'上午' | '下午' | '全天'>('全天');
  const [formScheduleType, setFormScheduleType] = useState<string>('門市巡店');
  const [formSelectedStores, setFormSelectedStores] = useState<string[]>([]);
  const [formSingleStore, setFormSingleStore] = useState<string>('');
  const [formNote, setFormNote] = useState<string>('');
  const [storeFilterKeyword, setStoreFilterKeyword] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  // 開啟彈窗時依請求模式初始化表單欄位
  useEffect(() => {
    if (!request) return;
    setFormError(null);
    setConfirmingDelete(false);
    setStoreFilterKeyword('');

    if (request.mode === 'edit' && request.editingItem) {
      const item = request.editingItem;
      setFormPersonName(item.personName);
      setFormPersonRole(item.personRole);
      setFormDate(item.scheduleDate);
      setFormTimeSlot((item.timeSlot as '上午' | '下午' | '全天') || '全天');
      setFormScheduleType(item.scheduleType);
      setFormSingleStore(item.storeName || '');
      setFormSelectedStores(item.storeName ? [item.storeName] : []);
      setFormNote(item.note || '');
    } else if (request.person) {
      const person = request.person;
      setFormPersonName(person.name);
      setFormPersonRole(person.role);
      setFormDate(request.dateStr || defaultDateStr);
      setFormTimeSlot('全天');
      setFormScheduleType(
        request.presetType || (person.role === 'beauty_director' ? '美容巡店' : '門市巡店')
      );
      setFormSelectedStores([]);
      setFormSingleStore('');
      setFormNote(request.presetType === '排休/休假' ? '例假排休' : '');
    }
  }, [request, defaultDateStr]);

  // 按 Esc 關閉彈窗（儲存中時鎖定防止誤關）
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, saving, onClose]);

  const selectedPersonInfo = useMemo(
    () => allSelectablePeople.find(p => p.name === formPersonName) || null,
    [allSelectablePeople, formPersonName]
  );

  // 該人員可勾選之門市清單
  const availableStoresForForm = useMemo(() => {
    let baseStores: string[] = [];
    if (selectedPersonInfo && selectedPersonInfo.stores.length > 0) {
      baseStores = selectedPersonInfo.stores;
    } else if (formPersonRole === 'beauty_director') {
      const dept = selectedPersonInfo?.department || userDepartment || '美容一處';
      for (const [reg, list] of Object.entries(storeRegions)) {
        for (const st of list) {
          if (isStoreInBeautyDirectorScope(st, reg, dept)) {
            baseStores.push(st);
          }
        }
      }
    } else {
      for (const list of Object.values(storeRegions)) {
        baseStores.push(...list);
      }
    }
    const unique = Array.from(new Set(baseStores));
    const q = storeFilterKeyword.trim().toLowerCase();
    if (!q) return unique;
    return unique.filter(s => s.toLowerCase().includes(q));
  }, [selectedPersonInfo, formPersonRole, userDepartment, storeFilterKeyword]);

  // 記錄目前所選人員在當前檢視區間內已預排的門市 → 日期對照，提醒避免重複排店
  const plannedStoreDateMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!formPersonName) return map;
    for (const s of schedules) {
      if (s.personName === formPersonName && s.storeName) {
        const key = normalizeStoreName(s.storeName);
        if (!map.has(key)) {
          map.set(key, s.scheduleDate);
        }
      }
    }
    return map;
  }, [schedules, formPersonName]);

  if (!isOpen) return null;

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError(null);

    const isStoreVisitType =
      formScheduleType === '門市巡店' ||
      formScheduleType === '美容巡店' ||
      formScheduleType === '技術考核/輔導';

    if (!editingItem && isStoreVisitType && formScheduleType !== '技術考核/輔導' && formSelectedStores.length === 0) {
      setFormError('請至少勾選 1 間預計巡視的門市');
      return;
    }

    setSaving(true);
    try {
      if (editingItem) {
        const res = await fetch(`${API_BASE_URL}/planned-schedules/${encodeURIComponent(editingItem.id)}`, {
          method: 'PUT',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            scheduleDate: formDate,
            timeSlot: formTimeSlot,
            scheduleType: formScheduleType,
            storeName: isStoreVisitType ? formSingleStore : '',
            note: formNote.trim(),
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || '更新預排行程失敗');
        }
        onClose();
        await onMutationSuccess(`已更新 ${formPersonName} 於 ${formDate} 之預排行程`);
      } else {
        const createdCount = isStoreVisitType && formSelectedStores.length > 0 ? formSelectedStores.length : 1;
        const res = await fetch(`${API_BASE_URL}/planned-schedules`, {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            personName: formPersonName,
            personRole: formPersonRole,
            department: selectedPersonInfo?.department || '',
            region: selectedPersonInfo?.region || '',
            scheduleDate: formDate,
            timeSlot: formTimeSlot,
            scheduleType: formScheduleType,
            storeNames: isStoreVisitType ? formSelectedStores : [],
            note: formNote.trim(),
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || '新增預排行程失敗');
        }
        onClose();
        await onMutationSuccess(`已新增 ${formPersonName} 共 ${createdCount} 筆預排行程`);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '網路連線異常，請稍後再試');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSchedule = async (item: PlannedScheduleItem) => {
    if (saving) return;
    setFormError(null);
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE_URL}/planned-schedules/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || '刪除失敗');
      }
      const label = item.storeName ? `${item.scheduleDate} ${item.storeName}` : `${item.scheduleDate} ${item.scheduleType}`;
      setConfirmingDelete(false);
      onClose();
      await onMutationSuccess(`已刪除「${item.personName} — ${label}」`);
    } catch (err) {
      setConfirmingDelete(false);
      setFormError(err instanceof Error ? err.message : '網路連線異常，請稍後再試');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={() => !saving && onClose()}
    >
      <div
        className="bg-white rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200 p-4 sm:p-6 space-y-4"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
              {editingItem ? '✏️ 編輯預排行程' : '➕ 新增預排行程'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              排定後將即時儲存於雲端資料庫並同步至預排週曆
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="p-1.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSaveSchedule} className="space-y-4">
          {/* 人員選擇（管理員新增時可自由切換；編輯或個人登入時唯讀鎖定） */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">
                排程人員
              </label>
              {isAdmin && !editingItem ? (
                <select
                  value={formPersonName}
                  onChange={e => {
                    const nextName = e.target.value;
                    setFormPersonName(nextName);
                    const found = allSelectablePeople.find(p => p.name === nextName);
                    if (found) {
                      setFormPersonRole(found.role);
                      setFormScheduleType(found.role === 'beauty_director' ? '美容巡店' : '門市巡店');
                      setFormSelectedStores([]);
                    }
                  }}
                  className="w-full min-h-[42px] px-3 py-2 text-sm font-bold border border-slate-300 rounded-xl outline-none"
                >
                  {allSelectablePeople.map(p => (
                    <option key={`${p.role}-${p.name}`} value={p.name}>
                      [{p.role === 'beauty_director' ? '美容總監' : p.title}] {p.name}
                      {p.region ? `（${p.region}）` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="min-h-[42px] px-3 py-2 rounded-xl bg-slate-100 border border-slate-200 text-sm font-extrabold text-slate-800 flex items-center gap-1.5">
                  <span>{formPersonRole === 'beauty_director' ? '🌸' : '👔'}</span>
                  <span>{formPersonName}</span>
                </div>
              )}
            </div>

            {/* 日期與時段 */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-extrabold text-slate-700 mb-1">
                  預排日期
                </label>
                <input
                  type="date"
                  required
                  value={formDate}
                  onChange={e => e.target.value && setFormDate(e.target.value)}
                  className="w-full min-h-[42px] px-2.5 py-2 text-sm font-bold bg-white border border-slate-300 rounded-xl outline-none focus:border-blue-500"
                />
                <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                  {[
                    { label: '今日', date: todayStr },
                    { label: '明日', date: shiftDateStr(todayStr, 1) },
                    { label: '下週同日', date: shiftDateStr(formDate || todayStr, 7) },
                  ].map(opt => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setFormDate(opt.date)}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold border cursor-pointer transition-colors ${formDate === opt.date
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-blue-50 hover:text-blue-700'
                        }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-extrabold text-slate-700 mb-1">
                  <Clock size={12} className="inline mr-1" />
                  時段
                </label>
                <div className="grid grid-cols-3 gap-1">
                  {TIME_SLOTS.map(slot => (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => setFormTimeSlot(slot)}
                      className={`min-h-[42px] rounded-xl text-xs font-extrabold border cursor-pointer transition-colors ${formTimeSlot === slot
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                    >
                      {slot}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* 行程類型選擇 */}
          <div>
            <label className="block text-xs font-extrabold text-slate-700 mb-1.5">
              行程類型
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(formPersonRole === 'beauty_director'
                ? BEAUTY_SCHEDULE_TYPES
                : MANAGER_SCHEDULE_TYPES
              ).map(t => {
                const active = formScheduleType === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setFormScheduleType(t.id);
                      setFormError(null);
                    }}
                    className={`min-h-[40px] px-3 py-2 rounded-xl border text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-all ${active
                      ? formPersonRole === 'beauty_director'
                        ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                        : 'bg-blue-600 text-white border-blue-600 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                  >
                    <span>{t.icon}</span>
                    <span>{t.id}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 門市選擇（新增時支援多間勾選一次排入；編輯單筆時為單選下拉） */}
          {(formScheduleType === '門市巡店' ||
            formScheduleType === '美容巡店' ||
            formScheduleType === '技術考核/輔導') && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2.5">
              {editingItem ? (
                <div>
                  <label className="block text-xs font-extrabold text-slate-700 mb-1">
                    預計巡視門市
                  </label>
                  <select
                    value={formSingleStore}
                    onChange={e => setFormSingleStore(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 text-sm font-bold bg-white border border-slate-300 rounded-xl"
                  >
                    <option value="">-- 不指定特定門市 --</option>
                    {availableStoresForForm.map(st => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-extrabold text-slate-800">
                      勾選當日預計巡視門市（可複選多間順路門市，已選{' '}
                      <strong className="text-blue-600">{formSelectedStores.length}</strong> 間）：
                    </span>
                    {formSelectedStores.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setFormSelectedStores([])}
                        className="text-[11px] font-bold text-rose-600 hover:underline cursor-pointer"
                      >
                        清空已選
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={storeFilterKeyword}
                    onChange={e => setStoreFilterKeyword(e.target.value)}
                    placeholder="輸入門市關鍵字快速篩選..."
                    className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-500"
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-48 overflow-y-auto pr-1">
                    {availableStoresForForm.map(st => {
                      const checked = formSelectedStores.includes(st);
                      const existingPlanDate = plannedStoreDateMap.get(normalizeStoreName(st));
                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() => {
                            setFormError(null);
                            setFormSelectedStores(prev =>
                              prev.includes(st) ? prev.filter(x => x !== st) : [...prev, st]
                            );
                          }}
                          title={existingPlanDate ? `此門市已預排於 ${existingPlanDate}` : undefined}
                          className={`min-h-[38px] px-2.5 py-1.5 rounded-lg border text-xs font-bold text-left flex items-center justify-between gap-1 cursor-pointer transition-all ${checked
                            ? formPersonRole === 'beauty_director'
                              ? 'bg-rose-600 text-white border-rose-600'
                              : 'bg-blue-600 text-white border-blue-600'
                            : existingPlanDate
                              ? 'bg-amber-50/70 text-slate-700 border-amber-200 hover:border-blue-300'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-blue-300'
                            }`}
                        >
                          <span className="truncate">
                            {checked ? '✓ ' : ''}
                            {st}
                          </span>
                          {existingPlanDate && !checked && (
                            <span className="shrink-0 text-[9px] font-extrabold px-1 py-0.5 rounded bg-amber-100 text-amber-800">
                              {existingPlanDate.slice(5).replace('-', '/')}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 重點備註（選排休/休假時提供假別快選膠囊） */}
          <div>
            <label className="block text-xs font-extrabold text-slate-700 mb-1">
              {formScheduleType === '排休/休假' ? '休假類別／備註說明（可點選快速標籤）' : '預計輔導重點／任務備註（選填）'}
            </label>
            {formScheduleType === '排休/休假' && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                {['例假排休', '特休假', '補休', '事假／病假', '半天排休'].map(tag => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setFormNote(tag)}
                    className={`px-2.5 py-1 rounded-full text-xs font-bold border cursor-pointer transition-colors ${formNote === tag
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-emerald-50 hover:text-emerald-700'
                      }`}
                  >
                    🌴 {tag}
                  </button>
                ))}
              </div>
            )}
            <input
              type="text"
              value={formNote}
              onChange={e => setFormNote(e.target.value)}
              placeholder={
                formScheduleType === '排休/休假'
                  ? '例：例假排休、特休假、下午補休...'
                  : '例：追蹤上週缺失改善、美容師剪工考核、參加營運月會...'
              }
              className="w-full min-h-[42px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl outline-none focus:border-blue-500"
            />
          </div>

          {/* 表單內錯誤提示（取代原生 alert） */}
          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2.5 text-xs font-bold text-rose-800"
            >
              <AlertTriangle size={15} className="text-rose-600 shrink-0 mt-0.5" />
              <span className="flex-1">{formError}</span>
              <button
                type="button"
                onClick={() => setFormError(null)}
                className="text-rose-500 hover:text-rose-800 cursor-pointer"
                aria-label="關閉錯誤提示"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* 二段式內嵌刪除確認區（取代原生 window.confirm） */}
          {editingItem && confirmingDelete && (
            <div className="rounded-xl bg-rose-50 border border-rose-300 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-rose-900">
                確定要刪除「{editingItem.personName} —{' '}
                {editingItem.storeName
                  ? `${editingItem.scheduleDate} ${editingItem.storeName}`
                  : `${editingItem.scheduleDate} ${editingItem.scheduleType}`}
                」嗎？
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmingDelete(false)}
                  className="min-h-[34px] px-3 py-1 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs font-bold cursor-pointer"
                >
                  保留
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleDeleteSchedule(editingItem)}
                  className="min-h-[34px] px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-60"
                >
                  {saving ? '刪除中...' : '確定刪除'}
                </button>
              </div>
            </div>
          )}

          {/* 底部操作按鈕 */}
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
            {editingItem && !confirmingDelete ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmingDelete(true)}
                className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-extrabold cursor-pointer"
              >
                <Trash2 size={14} />
                <span>刪除此預排</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className={`min-h-[42px] px-5 py-2 rounded-xl text-white text-xs sm:text-sm font-extrabold shadow-sm cursor-pointer disabled:opacity-60 ${formPersonRole === 'beauty_director'
                  ? 'bg-gradient-to-r from-rose-600 to-fuchsia-600 hover:from-rose-500 hover:to-fuchsia-500'
                  : 'bg-blue-600 hover:bg-blue-700'
                  }`}
              >
                {saving
                  ? '儲存中...'
                  : editingItem
                    ? '儲存變更'
                    : formSelectedStores.length > 1
                      ? `一次新增 ${formSelectedStores.length} 筆預排`
                      : '確認新增預排'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
