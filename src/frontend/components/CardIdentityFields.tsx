/**
 * คอมโพเนนต์: CardIdentityFields
 * ช่องข้อมูลที่ CreditCardForm และ LoanForm ใช้ร่วมกัน: ชื่อ, ธนาคาร/ผู้ออกบัตร + preview, บัญชีที่จ่ายผ่าน,
 * ชื่อบัญชีที่ใช้รวมยอด, เลข 4 ตัวท้าย, สีประจำบัตร
 *
 * Presentational only: ไม่มี state ภายใน ไม่เรียก API — รับ props เข้า ส่ง callback ออก
 * ตรรกะผู้ออกบัตร → สี และสีที่แสดงในช่องสวอตช์เป็นไปตาม BR-CC-021…023, BR-BA-006
 */

import type { RefObject } from 'react';
import { CARD_COLORS } from '../../shared/utils/creditCardUtils';
import { BASE_CARD_COLORS } from '../../shared/utils/creditCardBasics';
import { BANK_ISSUERS, BANK_ISSUER_KEYS, isBankIssuerKey } from '../../shared/utils/creditCardBankCatalog';
import type { BankAccount } from '../../shared/utils/bankAccountShape';
import { Icons } from './Icons';
import BankIssuerMark from './BankIssuerMark';

interface ExistingCardColor {
  id?: string;
  color?: string;
}

export interface CardIdentityValue {
  name: string;
  bankIssuer: string;
  bankName: string;
  bankAccountId: string;
  last4: string;
  color: string;
}

interface CardIdentityFieldsProps {
  value: CardIdentityValue;
  cardId?: string;
  existingCards?: ExistingCardColor[];
  bankAccounts?: BankAccount[];
  errors?: Record<string, string>;
  // The caller owns field-level state; these setters mirror CreditCardFormState's setField shape.
  onNameChange: (value: string) => void;
  onIssuerChange: (key: string, color: string) => void;
  onBankAccountIdChange: (value: string) => void;
  onBankNameChange: (value: string) => void;
  onLast4Change: (value: string) => void;
  onColorChange: (value: string) => void;
  // Labels differ by type (loan vs credit card); the parent decides the copy.
  groupLabel: string;
  nameLabel: string;
  namePlaceholder: string;
  firstFieldRef?: RefObject<HTMLInputElement | null>;
}

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const INPUT = `min-h-11 w-full rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-base text-primary outline-none transition-colors duration-fast ease-graphite focus:border-accent aria-[invalid=true]:border-neg ${FOCUS_RING}`;
const LABEL = 'text-sm font-medium text-secondary';
const HELPER = 'text-xs leading-relaxed text-tertiary';
const ERROR_TEXT = 'text-xs text-neg';
const GROUP_TITLE = 'text-xs font-semibold uppercase tracking-[0.02em] text-tertiary';

/**
 * ช่องข้อมูลตัวตนที่ฟอร์มบัตรเครดิตและฟอร์มสินเชื่อใช้ร่วมกัน ควบคุมผ่าน props ทั้งหมด
 */
export default function CardIdentityFields({
  value,
  cardId,
  existingCards = [],
  bankAccounts = [],
  errors = {},
  onNameChange,
  onIssuerChange,
  onBankAccountIdChange,
  onBankNameChange,
  onLast4Change,
  onColorChange,
  groupLabel,
  nameLabel,
  namePlaceholder,
  firstFieldRef
}: CardIdentityFieldsProps) {
  const describedBy = (field: string) => (errors[field] ? `card-${field}-error` : undefined);

  const usedColors = new Set(
    existingCards.filter(item => item?.id !== cardId).map(item => item?.color)
  );

  const isNamedIssuer = isBankIssuerKey(value.bankIssuer) && value.bankIssuer !== 'other';
  const swatchColors = isNamedIssuer ? CARD_COLORS : BASE_CARD_COLORS;

  const getSwatchLabel = (color: string) => {
    const baseIndex = BASE_CARD_COLORS.indexOf(color);
    if (baseIndex !== -1) return `สีที่ ${baseIndex + 1}`;
    const issuerEntry = Object.entries(BANK_ISSUERS).find(([key, issuer]) => key !== 'other' && issuer.color === color);
    return issuerEntry ? `สี${issuerEntry[1].label}` : `สีที่ ${swatchColors.indexOf(color) + 1}`;
  };

  const handleIssuerChange = (key: string) => {
    if (!isBankIssuerKey(key)) return;
    onIssuerChange(key, key === 'other' ? '' : BANK_ISSUERS[key].color);
  };

  return (
    <fieldset className="m-0 flex flex-col gap-space-3 border-0 p-0">
      <legend className={GROUP_TITLE}>{groupLabel}</legend>

      <div className="flex flex-col gap-space-1">
        <label className={LABEL} htmlFor="cc-name">{nameLabel} <span className="text-neg">*</span></label>
        <input id="cc-name" name="name" ref={firstFieldRef} type="text" className={INPUT} maxLength={40} value={value.name} onChange={(event) => onNameChange(event.target.value)} placeholder={namePlaceholder} aria-invalid={errors.name ? 'true' : undefined} aria-describedby={describedBy('name')} />
        {errors.name && <span id="card-name-error" className={ERROR_TEXT}>{errors.name}</span>}
      </div>

      <div className="flex flex-col gap-space-1">
        <label className={LABEL} htmlFor="cc-issuer">ธนาคาร / ผู้ออกบัตร</label>
        <div className="flex items-center gap-space-2">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm border border-border-interactive bg-surface-2">
            <BankIssuerMark card={{ bankIssuer: value.bankIssuer, color: value.color }} size={40} decorative />
          </div>
          <select id="cc-issuer" name="bankIssuer" className={`${INPUT} flex-1`} value={value.bankIssuer || 'other'} onChange={(event) => handleIssuerChange(event.target.value)} aria-describedby="cc-issuer-help">
            {BANK_ISSUER_KEYS.map(key => <option key={key} value={key}>{BANK_ISSUERS[key].label}</option>)}
          </select>
        </div>
        <span id="cc-issuer-help" className={HELPER}>เลือกแล้วระบบจะเลือกสีแบรนด์ให้ เปลี่ยนสีเองได้ด้านล่าง</span>
      </div>

      <div className="flex flex-col gap-space-1">
        <label className={LABEL} htmlFor="cc-account">จ่ายผ่านบัญชี</label>
        <select
          id="cc-account"
          name="bankAccountId"
          className={INPUT}
          value={value.bankAccountId}
          onChange={event => onBankAccountIdChange(event.target.value)}
          aria-invalid={errors.bankAccountId ? 'true' : undefined}
          aria-describedby={`cc-account-help-1 cc-account-help-2${errors.bankAccountId ? ' card-bankAccountId-error' : ''}`}
        >
          <option value="">ไม่ระบุ (ใช้ชื่อบัญชีด้านล่าง)</option>
          {value.bankAccountId && !bankAccounts.some(account => account.id === value.bankAccountId) && (
            <option value={value.bankAccountId}>บัญชีเดิม (ไม่พบในรายการ)</option>
          )}
          {bankAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select>
        <span id="cc-account-help-1" className={HELPER}>บัญชีของคุณที่ใช้จ่ายบัตรใบนี้ (ไม่ใช่ธนาคารผู้ออกบัตร)</span>
        <span id="cc-account-help-2" className={HELPER}>
          {bankAccounts.length > 0
            ? 'ยอดผ่อนและยอดบัตรจะรวมเข้าบัญชีนี้ในหน้าค่าใช้จ่าย'
            : 'ยังไม่มีบัญชีธนาคาร — เพิ่มได้ที่หน้า ตั้งค่า'}
        </span>
        {errors.bankAccountId && <span id="card-bankAccountId-error" className={ERROR_TEXT}>{errors.bankAccountId}</span>}
      </div>

      <div className="flex flex-col gap-space-1">
        <label className={LABEL} htmlFor="cc-bank">ชื่อบัญชีที่ใช้รวมยอด (ไม่บังคับ)</label>
        <input id="cc-bank" name="bankName" type="text" className={INPUT} maxLength={40} value={value.bankName} onChange={(event) => onBankNameChange(event.target.value)} placeholder="เช่น KTC หรือ SPayLater" aria-describedby="cc-bank-help-1 cc-bank-help-2" />
        <span id="cc-bank-help-1" className={HELPER}>ใช้รวมยอดเมื่อไม่ได้เลือก “จ่ายผ่านบัญชี” และชื่อตรงกับบัญชีธนาคารที่มีอยู่</span>
        <span id="cc-bank-help-2" className={HELPER}>ใส่ชื่อผลิตภัณฑ์เพิ่มได้ เช่น SPayLater</span>
      </div>

      <div className="flex flex-col gap-space-1">
        <label className={LABEL} htmlFor="cc-last4">เลข 4 ตัวท้าย</label>
        <input id="cc-last4" name="last4" type="text" inputMode="numeric" className={`${INPUT} max-w-[140px]`} maxLength={4} value={value.last4} onChange={(event) => onLast4Change(event.target.value.replace(/\D/g, ''))} placeholder="1234" aria-invalid={errors.last4 ? 'true' : undefined} aria-describedby={describedBy('last4')} />
        {errors.last4 && <span id="card-last4-error" className={ERROR_TEXT}>{errors.last4}</span>}
      </div>

      <div className="flex flex-col gap-space-1">
        <span className={LABEL} id="cc-color-label">สีประจำบัตร</span>
        <div className="flex flex-wrap gap-space-2" role="radiogroup" aria-labelledby="cc-color-label">
          {swatchColors.map(color => {
            const selected = value.color === color;
            return (
              <button
                key={color}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={`${getSwatchLabel(color)}${usedColors.has(color) ? ' (ใช้กับบัตรอื่นแล้ว)' : ''}`}
                className={`relative flex h-11 w-11 items-center justify-center rounded-sm border-2 text-white ${selected ? 'border-white shadow-[0_0_0_3px_rgba(212,168,87,0.45)]' : 'border-transparent'} ${FOCUS_RING} ${usedColors.has(color) ? 'after:absolute after:bottom-1 after:h-1 after:w-1 after:rounded-full after:bg-white/85 after:content-[\'\']' : ''}`}
                style={{ background: color }}
                onClick={() => onColorChange(color)}
              >
                {selected && <Icons.Check size={16} color="#fff" />}
              </button>
            );
          })}
        </div>
      </div>
    </fieldset>
  );
}
