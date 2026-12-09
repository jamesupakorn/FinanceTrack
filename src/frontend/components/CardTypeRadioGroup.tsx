/**
 * คอมโพเนนต์: CardTypeRadioGroup
 * radiogroup เลือกประเภท (บัตรเครดิต / สินเชื่อส่วนบุคคล / สินเชื่อบ้าน) ตอนสร้างใหม่เท่านั้น
 * ใช้ร่วมกันระหว่าง CreditCardForm และ LoanForm เพื่อให้มี class สถานะเลือก/ไม่เลือกชุดเดียว (FR-2)
 *
 * Presentational only: ไม่มี state ภายใน
 */

import { CARD_TYPES, CARD_TYPE_LABELS, type CardType } from '../../shared/utils/creditCardUtils';
import { Icons } from './Icons';

interface CardTypeRadioGroupProps {
  value: CardType;
  onChange: (next: CardType) => void;
}

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const GROUP_TITLE = 'text-xs font-semibold uppercase tracking-[0.02em] text-tertiary';
// Same class strings as InstallmentPlanForm's radio/read-only patterns, defined locally like the rest above.
const RADIO_OPTION = `flex min-h-11 flex-col items-center justify-center gap-[2px] rounded-sm border-2 border-border-interactive px-space-3 text-center text-sm transition-colors duration-fast ease-graphite ${FOCUS_RING}`;
// Use a filled accent surface for the selected type: the subtle tint alone was visually
// indistinguishable from the unselected surface in the form. (FR-2, spec-loan-payment-corrections.md)
const RADIO_OPTION_ACTIVE = 'border-2 border-accent bg-accent font-semibold text-on-accent';
const RADIO_OPTION_INACTIVE = 'bg-surface-2 font-medium text-secondary';

/**
 * radiogroup "ประเภท" สำหรับโหมดสร้างใหม่ (ไม่แสดงในโหมดแก้ไข เพราะเปลี่ยนประเภทไม่ได้)
 */
export default function CardTypeRadioGroup({ value, onChange }: CardTypeRadioGroupProps) {
  return (
    <fieldset className="m-0 flex flex-col gap-space-2 border-0 p-0">
      <legend className={GROUP_TITLE}>ประเภท</legend>
      <div className="grid grid-cols-1 gap-space-2 md:grid-cols-3" role="radiogroup" aria-label="ประเภท">
        {CARD_TYPES.map(type => {
          const selected = value === type;
          return (
            <button
              key={type}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`${RADIO_OPTION} ${selected ? RADIO_OPTION_ACTIVE : RADIO_OPTION_INACTIVE}`}
              onClick={() => onChange(type)}
            >
              <span className="flex items-center justify-center gap-space-2">
                {CARD_TYPE_LABELS[type].label}
                {selected && <Icons.Check size={16} />}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
