/**
 * คอมโพเนนต์: IncomeTable
 * จัดการข้อมูลรายรับรายเดือน พร้อมรองรับรายการแบบกำหนดเอง
 *
 * Graphite redesign (income-expense-graphite pass) — Tailwind only (UX_SPEC §5.1 C11 / §6.5 base /
 * §6.6 lg), ไม่มี IncomeTable.module.css อีกต่อไป — โครงสร้าง/logic ทั้งหมดคงเดิม (K12/K13/K14 conform
 * อยู่แล้วในโค้ดเดิม ตาม UX_SPEC §8.1 — เปลี่ยนแค่ className ยกเว้นจุด markDirty ที่เพิ่มใหม่)
 */

import { useState, useEffect, useMemo, useRef, type Dispatch, type FocusEvent, type SetStateAction } from 'react';
import type { MonthKey } from '../../shared/types/domain';
import {
  formatCurrency,
  parseAndFormat,
  parseToNumber,
  formatIncomeData,
  handleNumberInput,
  handleNumberBlur,
  DEFAULT_INCOME_ITEMS
} from '../../shared/utils/frontend/numberUtils';
import { formatIncomeForSave } from '../../shared/utils/incomeUtils';
import { incomeAPI, salaryAPI } from '../../shared/utils/frontend/apiUtils';
import { showToast } from '../../shared/utils/frontend/toast';
import { buildDraftSnapshot, isDraftRow, type DraftSnapshot } from '../../shared/utils/frontend/draftRows';
import { Icons } from './Icons';
import LoadingNotice from './LoadingNotice';
import ListToolbar from './ListToolbar';
import { useListCriteria } from '../contexts/ListViewContext';
import { compareListValues, matchesListQuery } from '../../shared/utils/frontend/listView';
import { useListProjection } from '../../shared/utils/frontend/useListProjection';
import { buildRowContexts, financialFieldLabel } from '../../shared/utils/frontend/fieldLabels';
import { randomInt } from '../../shared/utils/randomId';

interface IncomeTableProps {
  selectedMonth: MonthKey | null | undefined;
  salaryUpdateTrigger?: number;
  onOpenSalaryModal?: () => void;
  onRegisterSave?: (handler: (() => Promise<void>) | null) => void;
  onSaved?: () => void;
  markDirty?: () => void;
}

type IncomeValues = Record<string, string>;
type IncomeLabels = Record<string, string>;
type IncomeSetter = Dispatch<SetStateAction<IncomeValues>>;

const CUSTOM_LABEL_FALLBACK = 'รายรับใหม่';

/**
 * อ่านเงินเดือนสุทธิจากข้อมูลเครื่องคำนวณเงินเดือน (salary record) ด้วย precedence เดียวกับ
 * computeTotalIncome (monthlySummary.ts) — summary.net_income (ภาษาอังกฤษ) ชนะก่อน ตามด้วย
 * สรุป.เงินได้สุทธิ (ภาษาไทย แบบเดิม) ค่าแรกที่ truthy ชนะ คืนค่าเป็นตัวเลข finite หรือ 0 เท่านั้น (ไม่คืน NaN)
 */
function readSalaryNetIncome(salaryData: unknown): number {
  if (!salaryData || typeof salaryData !== 'object') return 0;
  const data = salaryData as Record<string, unknown>;

  const summary = data.summary;
  const netIncomeFromSummary = summary && typeof summary === 'object' && 'net_income' in summary
    ? (summary as Record<string, unknown>).net_income
    : undefined;

  const summaryThai = data['สรุป'];
  const netIncomeFromSummaryThai = summaryThai && typeof summaryThai === 'object' && 'เงินได้สุทธิ' in summaryThai
    ? (summaryThai as Record<string, unknown>)['เงินได้สุทธิ']
    : undefined;

  let selected: unknown = 0;
  for (const value of [netIncomeFromSummary, netIncomeFromSummaryThai]) {
    if (value) {
      selected = value;
      break;
    }
  }
  const parsed = typeof selected === 'number' ? selected : parseFloat(String(selected));
  return Number.isFinite(parsed) ? parsed : 0;
}

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const INPUT = `h-11 w-full rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-base text-primary outline-none ${FOCUS_RING}`;
const REMOVE_BTN = `flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border-interactive bg-surface-2 text-neg ${FOCUS_RING}`;

// Draft ink (UX_SPEC §5.2, D6): 2px dashed left rule in --warn + a C8 chip. `warn`, not accent —
// draft status is not an action. Style object overrides only the left edge so the other 3 sides
// keep the card's normal solid border (Tailwind has no per-side border-style utility).
const draftRuleStyle = { borderLeftStyle: 'dashed' as const, borderLeftWidth: '2px', borderLeftColor: 'var(--warn)' };
const DRAFT_CHIP = 'mt-space-2 inline-flex w-fit items-center gap-1 rounded-full border border-warn/40 bg-warn/10 px-space-2 py-[2px] text-xs font-medium text-primary';
function DraftChip() {
  return (
    <span className={DRAFT_CHIP}>
      <Icons.PencilSimple size={12} color="var(--warn)" />
      ยังไม่ได้บันทึก
    </span>
  );
}

/**
 * ตารางแก้ไขรายรับรายเดือน
 */
export default function IncomeTable({ selectedMonth, salaryUpdateTrigger, onOpenSalaryModal, onRegisterSave, onSaved, markDirty }: IncomeTableProps) {
  const [editIncome, setEditIncome] = useState<IncomeValues>({});
  const [incomeLabels, setIncomeLabels] = useState<IncomeLabels>({});
  const [persistedKeys, setPersistedKeys] = useState<string[]>([]);
  const [salaryNetIncome, setSalaryNetIncome] = useState<number | string>(0);
  const [pendingScrollKey, setPendingScrollKey] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Draft ink snapshot (D6, §5.2): taken on load/month-change and retaken only after a successful
  // save — a ref, not state, because it must never itself trigger a re-render (draft-ness is read
  // during render instead). 'salary' is never included: it isn't user-editable here (§Edge case —
  // written only by SalaryCalculator).
  const draftSnapshotRef = useRef<DraftSnapshot>(new Map());
  const incomeFieldsOf = (values: IncomeValues, labels: IncomeLabels) => (key: string): Record<string, unknown> => (
    { name: labels[key] ?? '', amount: values[key] ?? '' }
  );
  const buildIncomeSnapshot = (values: IncomeValues, labels: IncomeLabels): DraftSnapshot => (
    buildDraftSnapshot(Object.keys(values).filter(key => key !== 'salary'), key => key, incomeFieldsOf(values, labels))
  );

  const defaultIncomeOrder = useMemo(() => DEFAULT_INCOME_ITEMS.map(item => item.key), []);
  const incomeKeyThaiMap = useMemo(() => {
    return DEFAULT_INCOME_ITEMS.reduce<Record<string, string>>((acc, item) => {
      acc[item.key] = item.label;
      return acc;
    }, {});
  }, []);

  useEffect(() => {
    if (!selectedMonth) {
      setEditIncome({});
      setIncomeLabels({});
      setPersistedKeys([]);
      setSalaryNetIncome(0);
      setIsLoading(false);
      draftSnapshotRef.current = new Map();
      return;
    }

    let cancelled = false;
    setIsLoading(true);

    const loadIncome = async () => {
      try {
        const data = await incomeAPI.getByMonth(selectedMonth);
        if (cancelled) return;
        const formatted = formatIncomeData(data, selectedMonth);
        setEditIncome(formatted.values || {});
        setIncomeLabels(formatted.labels as IncomeLabels || {});
        setPersistedKeys(formatted.persistedKeys || Object.keys(formatted.values || {}));
        draftSnapshotRef.current = buildIncomeSnapshot(formatted.values || {}, (formatted.labels as IncomeLabels) || {});
      } catch (error) {
        console.error('Error loading income data:', error);
      }
    };

    // display-only (I1): ไม่เขียนลง editIncome.salary อีกต่อไป — ค่านี้แสดงผลเท่านั้น ที่เขียนจริง
    // (income.salary ที่บันทึกลง DB) เป็นหน้าที่ของ SalaryCalculator ล้วน ๆ (R-SBC-2)
    const loadSalary = async () => {
      setSalaryNetIncome(0); // รีเซ็ตก่อนยิง GET กันไม่ให้ค่าของเดือนก่อนหน้าค้างอยู่ตอน GET ล้มเหลว (F-SBC-3)
      try {
        const salaryData = await salaryAPI.getByMonth(selectedMonth);
        if (cancelled) return;
        setSalaryNetIncome(readSalaryNetIncome(salaryData));
      } catch (error) {
        console.error('Error loading salary data:', error);
      }
    };

    // รอทั้งสอง endpoint ก่อนปิด loading — เดิมไม่มี isLoading เลย ช่วงระหว่างรอ fetch จะขึ้น
    // "ยังไม่มีข้อมูลรายรับ" หลอกผู้ใช้ว่าข้อมูลหาย (critique 2026-08-29 P2)
    Promise.allSettled([loadIncome(), loadSalary()]).then(() => {
      if (!cancelled) setIsLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [selectedMonth, salaryUpdateTrigger]);

  useEffect(() => {
    if (!pendingScrollKey) return;
    const tryScroll = () => {
      if (typeof document === 'undefined') return false;
      const targets = Array.from(document.querySelectorAll<HTMLElement>(`[data-income-key="${pendingScrollKey}"]`));
      const target = targets.find((node) => node.offsetParent !== null) || targets[0];
      if (!target) return false;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const firstInput = target.querySelector<HTMLInputElement>('input[type="text"]');
      if (firstInput && typeof firstInput.focus === 'function') {
        firstInput.focus({ preventScroll: true });
      }
      return true;
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = tryScroll();
    if (!done) {
      timer = setTimeout(() => {
        if (tryScroll()) {
          setPendingScrollKey(null);
        }
      }, 80);
      return () => clearTimeout(timer!);
    }
    setPendingScrollKey(null);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [editIncome, pendingScrollKey]);

  // แถวเงินเดือนอยู่อันดับแรกเสมอ ไม่ว่า editIncome จะมี key 'salary' หรือไม่ก็ตาม (D-SBC-1, F-SBC-1)
  // editIncome เป็น {} จนกว่า income GET จะเสร็จ จึงยังคงแสดง LoadingNotice ตามเดิมตอนกำลังโหลด
  const sortedIncomeKeys = useMemo(() => {
    const keys = Object.keys(editIncome || {});
    if (keys.length === 0) return [];
    const rest = keys.filter(key => key !== 'salary');
    const defaults = defaultIncomeOrder.filter(key => key !== 'salary' && rest.includes(key));
    const custom = rest.filter(key => !defaultIncomeOrder.includes(key));
    return ['salary', ...defaults, ...custom];
  }, [editIncome, defaultIncomeOrder]);

  const hasIncomeRows = sortedIncomeKeys.length > 0;

  const getDisplayLabel = (key: string): string => {
    const stored = incomeLabels[key];
    if (typeof stored === 'string' && stored.trim().length > 0) return stored.trim();
    if (incomeKeyThaiMap[key]) return incomeKeyThaiMap[key];
    return CUSTOM_LABEL_FALLBACK;
  };

  const getInputLabelValue = (key: string): string => {
    const stored = incomeLabels[key];
    if (stored !== undefined && stored !== null) return stored;
    if (incomeKeyThaiMap[key]) return incomeKeyThaiMap[key];
    return CUSTOM_LABEL_FALLBACK;
  };

  const getSalaryDisplayValue = (): number => {
    if (salaryNetIncome && !Number.isNaN(Number(salaryNetIncome))) {
      return Number(salaryNetIncome);
    }
    const stored = editIncome.salary;
    if (stored && !Number.isNaN(parseToNumber(stored))) {
      return parseToNumber(stored);
    }
    return 0;
  };

  // จุดอ่านจำนวนเงินจุดเดียวสำหรับทุกแถว (แถว, filter, sort, รวม) เพื่อไม่ให้ค่าขัดแย้งกันเอง (F-SBC-2)
  const amountOf = (key: string): number => (key === 'salary' ? getSalaryDisplayValue() : parseToNumber(editIncome[key] ?? 0));

  const [criteria, setCriteria] = useListCriteria('income');
  const projection = useListProjection({
    rows: sortedIncomeKeys,
    getId: key => key,
    matches: key => matchesListQuery(getDisplayLabel(key), criteria.query) &&
      (!criteria.filters.amount || (criteria.filters.amount === 'zero'
        ? amountOf(key) === 0 : amountOf(key) !== 0)),
    compare: (a, b) => {
      const [field, direction] = criteria.order.split(':');
      if (!field) return 0;
      return compareListValues(field === 'name' ? getDisplayLabel(a) : amountOf(a),
        field === 'name' ? getDisplayLabel(b) : amountOf(b), direction === 'desc');
    },
    criteriaKey: JSON.stringify(criteria),
    datasetKey: JSON.stringify([selectedMonth, isLoading, salaryUpdateTrigger]),
    editable: true
  });

  // บริบทแถวคำนวณจากทุกแถว (ไม่ใช่เฉพาะที่ผ่าน filter) ลำดับ "รายการที่ N" จึงไม่เปลี่ยนตาม filter/เรียงลำดับ
  const rowContextByKey = useMemo(() => {
    const contexts = buildRowContexts(sortedIncomeKeys.map(getDisplayLabel));
    return new Map(sortedIncomeKeys.map((key, index) => [key, contexts[index]]));
  }, [sortedIncomeKeys, incomeLabels]);
  const amountLabel = (key: string) => financialFieldLabel('จำนวนเงินรายรับ', rowContextByKey.get(key) ?? getDisplayLabel(key));

  const handleIncomeNameChange = (key: string, value: string) => {
    setIncomeLabels(prev => ({ ...prev, [key]: value }));
  };

  const handleIncomeNameBlur = (key: string, value: string) => {
    const cleaned = (value || '').trim();
    setIncomeLabels(prev => ({
      ...prev,
      [key]: cleaned.length ? cleaned : (incomeKeyThaiMap[key] || CUSTOM_LABEL_FALLBACK)
    }));
  };

  const handleAmountInputFocus = (event: FocusEvent<HTMLInputElement>) => {
    event.target.select();
  };

  const updateIncomeInput = (value: string, setter: IncomeSetter, key: string) => {
    handleNumberInput(value, setter as (arg: unknown) => void, key);
  };

  const blurIncomeInput = (value: string, setter: IncomeSetter, key: string) => {
    handleNumberBlur(value, setter as (arg: unknown) => void, key);
  };

  const handleAddIncomeItem = () => {
    markDirty?.(); // K17 — คำสั่งแรกเสมอ: ปุ่มนี้เป็น onClick ไม่ใช่ input/change จึงไม่ bubble ไปโดน
                    // ตัวจับ isDirty ของ WorkspaceShell.js เอง (spec.md §Files "The C11 dirty signal")
    const uniqueKey = `custom_${Date.now()}_${randomInt(1000)}`;
    setEditIncome(prev => ({
      ...prev,
      [uniqueKey]: parseAndFormat(0)
    }));
    setIncomeLabels(prev => ({
      ...prev,
      [uniqueKey]: CUSTOM_LABEL_FALLBACK
    }));
    setPendingScrollKey(uniqueKey);
  };

  const handleDeleteIncomeItem = (key: string) => {
    if (key === 'salary') return;
    markDirty?.(); // K17 — เดียวกับข้างบน
    setEditIncome(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setIncomeLabels(prev => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const totalIncomeValue = useMemo(() => {
    return sortedIncomeKeys.reduce((sum, key) => sum + amountOf(key), 0);
  }, [sortedIncomeKeys, editIncome, salaryNetIncome]);

  const handleSave = async (): Promise<void> => {
    if (!selectedMonth) return;
    try {
      // salary ไม่ถูกส่งไปบันทึกเด็ดขาด (R-SBC-6/AC-SBC-04) — ค่าของแถวนี้มาจาก getSalaryDisplayValue()
      // ซึ่งอ่านจาก salary record เท่านั้น เขียนกลับไปที่ income.salary ไม่ได้ ไม่งั้นจะสร้างบั๊ก write-back
      // ตัวเดิมที่ fix นี้เอาออกขึ้นมาใหม่ ผู้เขียนตัวจริงของ income.salary คือ SalaryCalculator (D2)
      const { salary: _salaryIsCalculatorOwned, ...incomeToSave } = editIncome;
      const currentKeys = Object.keys(incomeToSave || {});
      const removedKeys = persistedKeys.filter(key => key !== 'salary' && !currentKeys.includes(key));
      const payload: Record<string, unknown> = formatIncomeForSave(incomeToSave, parseToNumber);

      if (removedKeys.length > 0) {
        payload.__removeKeys = removedKeys;
      }

      const labelPayload: Record<string, string> = {};
      Object.entries(incomeLabels || {}).forEach(([key, label]) => {
        const clean = (label || '').trim();
        if (!clean) return;
        const defaultLabel = incomeKeyThaiMap[key] || CUSTOM_LABEL_FALLBACK;
        if (key.startsWith('custom_') || clean !== defaultLabel) {
          labelPayload[key] = clean;
        }
      });
      if (Object.keys(labelPayload).length > 0) {
        payload.__labels = labelPayload;
      }

      await incomeAPI.save(selectedMonth, payload);
      const refreshed = await incomeAPI.getByMonth(selectedMonth);
      const formatted = formatIncomeData(refreshed, selectedMonth);
      setEditIncome(formatted.values || {});
      setIncomeLabels(formatted.labels as IncomeLabels || {});
      setPersistedKeys(formatted.persistedKeys || Object.keys(formatted.values || {}));
      // §5.2: the snapshot is retaken only after a successful save — a failed save (catch below)
      // leaves draftSnapshotRef untouched, so rows stay draft (E7).
      draftSnapshotRef.current = buildIncomeSnapshot(formatted.values || {}, (formatted.labels as IncomeLabels) || {});
      showToast('บันทึกรายรับสำเร็จ');
      projection.refresh();
      onSaved?.();
    } catch (error) {
      console.error('Error saving income data:', error);
      showToast('บันทึกไม่สำเร็จ กรุณาลองใหม่', 'error');
    }
  };

  // ลงทะเบียนฟังก์ชันบันทึกของตัวเองไว้กับ ref ของ WorkspaceShell (Amendment A5 — เดิมคือ effect ที่ฟัง
  // ตัวนับ Save All ตาม ADR-003) handleSave เป็นฟังก์ชันใหม่ทุก render จึง effect นี้รันทุก render ก็จริง
  // แต่ onRegisterSave เขียนแค่ ref ไม่มี setState จึงไม่ re-render ซ้อน (ห้ามเปลี่ยนเป็น setState เด็ดขาด
  // — จะวนไม่จบ ดู ADR-018 §2 / AC-A5-23)
  useEffect(() => {
    if (!onRegisterSave) return undefined;
    onRegisterSave(handleSave);
    return () => onRegisterSave(null);
  }, [onRegisterSave, handleSave]);

  return (
    <div>
      {hasIncomeRows ? (
        <>
          <div className="mb-space-4 flex flex-wrap items-start justify-between gap-space-3">
            <div>
              <h3 className="text-lg font-medium text-primary">ปรับรายการรายรับได้เอง</h3>
              <p className="mt-space-1 text-sm text-secondary">เพิ่ม ลบ หรือแก้ไขชื่อรายการรายรับให้ตรงกับชีวิตจริงได้เลย</p>
            </div>
            <button type="button" className={`min-h-11 shrink-0 rounded-sm bg-accent px-space-4 text-sm font-medium text-on-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2`} onClick={handleAddIncomeItem}>
              + เพิ่มรายการรายรับ
            </button>
          </div>

          {!isLoading && <ListToolbar label="รายรับ" criteria={criteria} onChange={setCriteria}
            visible={projection.items.length} total={sortedIncomeKeys.length}
            changed={projection.changed} onRefresh={projection.refresh} pinned={projection.pinnedIds.size}
            filters={[{ key: 'amount', label: 'จำนวนเงิน', options: [
              { value: 'nonzero', label: 'ไม่เป็นศูนย์' }, { value: 'zero', label: 'เป็นศูนย์' }
            ] }]}
            orders={[
              { value: 'name:asc', label: 'ชื่อ: ก–ฮ / A–Z' },
              { value: 'name:desc', label: 'ชื่อ: ฮ–ก / Z–A' },
              { value: 'amount:asc', label: 'จำนวนเงิน: น้อยไปมาก' },
              { value: 'amount:desc', label: 'จำนวนเงิน: มากไปน้อย' }
            ]} />}

          {/* md+: C5 table */}
          <div className="hidden overflow-x-auto rounded-md border border-border-default md:block">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-border-subtle bg-surface-2">
                  <th className="p-space-3 text-left text-xs font-medium text-secondary">รายการ</th>
                  <th className="p-space-3 text-right text-xs font-medium text-secondary">จำนวนเงิน (บาท)</th>
                </tr>
              </thead>
              <tbody>
                {projection.items.map((itemKey) => {
                  const label = getDisplayLabel(itemKey);
                  const inputLabelValue = getInputLabelValue(itemKey);
                  const isSalary = itemKey === 'salary';
                  // §5.2: salary isn't user-editable here, so it's never draft (and never passed to isDraftRow).
                  const isDraft = !isSalary && isDraftRow(itemKey, draftSnapshotRef.current, key => key, incomeFieldsOf(editIncome, incomeLabels));
                  return (
                    <tr key={itemKey} className="border-b border-border-subtle last:border-b-0" data-income-key={itemKey}>
                      <td className="p-space-3 align-middle" style={isDraft ? draftRuleStyle : undefined}>
                        {isSalary ? (
                          onOpenSalaryModal ? (
                            <button
                              type="button"
                              className={`flex items-center gap-space-2 text-left text-primary ${FOCUS_RING}`}
                              onClick={() => onOpenSalaryModal?.()}
                              aria-haspopup="dialog"
                              aria-label="แก้ไขเงินเดือน — เปิดเครื่องคำนวณเงินเดือน"
                            >
                              <span>{label}</span>
                              <span className="rounded-full bg-info/10 px-space-2 py-[2px] text-xs font-medium text-info">จากระบบเงินเดือน</span>
                              <Icons.Edit size={14} />
                            </button>
                          ) : (
                            <div className="flex items-center gap-space-2 text-primary">
                              <span>{label}</span>
                              <span className="rounded-full bg-info/10 px-space-2 py-[2px] text-xs font-medium text-info">จากระบบเงินเดือน</span>
                            </div>
                          )
                        ) : (
                          <div className="flex min-w-0 flex-col gap-space-2">
                            <div className="flex min-w-0 items-center gap-space-3">
                              <input
                                type="text"
                                className={`${INPUT} flex-1`}
                                value={inputLabelValue}
                                onChange={(event) => handleIncomeNameChange(itemKey, event.target.value)}
                                onBlur={(event) => handleIncomeNameBlur(itemKey, event.target.value)}
                                placeholder="ชื่อรายการ"
                              />
                              <button
                                type="button"
                                className={REMOVE_BTN}
                                onClick={() => handleDeleteIncomeItem(itemKey)}
                                aria-label={`ลบ ${label}`}
                              >
                                <Icons.X size={16} />
                              </button>
                            </div>
                            {isDraft && <DraftChip />}
                          </div>
                        )}
                      </td>
                      <td className="p-space-3 text-right align-middle">
                        {isSalary ? (
                          <div>
                            <span className="font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums text-primary">
                              {formatCurrency(getSalaryDisplayValue())}
                            </span>
                            <br />
                            <small className="text-xs text-tertiary">(จากระบบเงินเดือน)</small>
                          </div>
                        ) : (
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editIncome[itemKey] ?? ''}
                            onChange={event => updateIncomeInput(event.target.value, setEditIncome, itemKey)}
                            onBlur={event => blurIncomeInput(event.target.value, setEditIncome, itemKey)}
                            onFocus={handleAmountInputFocus}
                            aria-label={amountLabel(itemKey)}
                            className={`${INPUT} text-right font-[family-name:var(--font-numeric)] tabular-nums`}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
                <tr className="bg-surface-2">
                  <td className="p-space-3 text-sm font-semibold text-primary">รวม</td>
                  <td className="p-space-3 text-right font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums text-primary">
                    {formatCurrency(totalIncomeValue)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* base tier: C4/C11 cards */}
          <div className="flex flex-col gap-space-3 md:hidden">
            {projection.items.map(itemKey => {
              const label = getDisplayLabel(itemKey);
              const inputLabelValue = getInputLabelValue(itemKey);
              const isSalary = itemKey === 'salary';
              const isDraft = !isSalary && isDraftRow(itemKey, draftSnapshotRef.current, key => key, incomeFieldsOf(editIncome, incomeLabels));
              return (
                <div
                  className="min-h-14 rounded-md border border-border-default bg-surface-2 p-space-4 [scroll-margin-top:calc(var(--topbar-safe-top,90px)+8px)]"
                  style={isDraft ? draftRuleStyle : undefined}
                  key={itemKey}
                  data-income-key={itemKey}
                >
                  {isSalary ? (
                    <div className="flex items-center justify-between gap-space-3">
                      {onOpenSalaryModal ? (
                        <button
                          type="button"
                          className={`flex flex-1 items-center gap-space-2 text-left text-primary ${FOCUS_RING}`}
                          onClick={() => onOpenSalaryModal?.()}
                          aria-haspopup="dialog"
                          aria-label="แก้ไขเงินเดือน — เปิดเครื่องคำนวณเงินเดือน"
                        >
                          <span className="font-medium">{label}</span>
                          <span className="rounded-full bg-info/10 px-space-2 py-[2px] text-xs font-medium text-info">จากระบบเงินเดือน</span>
                          <Icons.Edit size={14} />
                        </button>
                      ) : (
                        <div className="flex items-center gap-space-2 text-primary">
                          <span className="font-medium">{label}</span>
                          <span className="rounded-full bg-info/10 px-space-2 py-[2px] text-xs font-medium text-info">จากระบบเงินเดือน</span>
                        </div>
                      )}
                      <span className="shrink-0 whitespace-nowrap font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums text-primary">
                        {formatCurrency(getSalaryDisplayValue())}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-space-3">
                      <div className="flex items-center gap-space-2">
                        <input
                          type="text"
                          className={`${INPUT} flex-1`}
                          value={inputLabelValue}
                          onChange={(event) => handleIncomeNameChange(itemKey, event.target.value)}
                          onBlur={(event) => handleIncomeNameBlur(itemKey, event.target.value)}
                          placeholder="ชื่อรายการ"
                        />
                        <button
                          type="button"
                          className={REMOVE_BTN}
                          onClick={() => handleDeleteIncomeItem(itemKey)}
                          aria-label={`ลบ ${label}`}
                        >
                          <Icons.X size={16} />
                        </button>
                      </div>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={editIncome[itemKey] ?? ''}
                        onChange={event => updateIncomeInput(event.target.value, setEditIncome, itemKey)}
                        onBlur={event => blurIncomeInput(event.target.value, setEditIncome, itemKey)}
                        onFocus={handleAmountInputFocus}
                        aria-label={amountLabel(itemKey)}
                        className={`${INPUT} text-right font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums`}
                        placeholder="0.00"
                      />
                      {isDraft && <DraftChip />}
                    </div>
                  )}
                </div>
              );
            })}
            <div className="flex min-h-14 items-center justify-between rounded-md border border-accent/40 bg-accent-muted p-space-4">
              <span className="text-sm font-semibold text-primary">รวม</span>
              <span className="font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums text-primary">
                {formatCurrency(totalIncomeValue)}
              </span>
            </div>
          </div>
        </>
      ) : isLoading ? (
        <LoadingNotice />
      ) : (
        <div className="rounded-md border border-dashed border-border-default bg-sunken p-space-4 text-sm text-secondary">ยังไม่มีข้อมูลรายรับสำหรับเดือนนี้</div>
      )}
    </div>
  );
}