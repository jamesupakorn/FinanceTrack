/**
 * คอมโพเนนต์: Icons
 * ชุดไอคอนมาตรฐานของระบบ — facade เดียวที่ครอบ `@phosphor-icons/react`
 * ห้ามไฟล์อื่น import `@phosphor-icons/react` ตรง ๆ ให้ผ่านไฟล์นี้เท่านั้น (AC-WR-11)
 */
import type { ComponentType } from 'react';
import {
  ChatText,
  Lock,
  Sun,
  Moon,
  CurrencyDollar,
  TrendUp,
  Wallet,
  House,
  CreditCard,
  PiggyBank,
  ChartBar,
  TrendDown,
  Plus,
  FloppyDisk,
  Trash,
  PencilSimple,
  GearSix,
  DotsThree,
  CaretDown,
  Check,
  Target,
  CalendarBlank,
  CaretLeft,
  CaretRight,
  X,
  Warning,
  ArrowDown,
  ArrowUp,
  CheckCircle,
  XCircle,
  Circle,
  Eye,
  EyeSlash,
  Confetti,
  ShieldCheck,
  AirplaneTilt,
  BookOpen,
  Car,
  FirstAidKit,
  CaretUp,
  type Icon as PhosphorIcon,
} from '@phosphor-icons/react';

export interface IconProps {
  size?: number;
  color?: string;
  className?: string;
  weight?: 'regular' | 'fill' | 'bold';
  'aria-label'?: string;
}

type IconComponent = ComponentType<IconProps>;

/**
 * สร้าง wrapper รอบคอมโพเนนต์ Phosphor หนึ่งตัว
 * - ไม่มี aria-label: ซ่อนจาก screen reader (aria-hidden) เพราะถือเป็นไอคอนตกแต่ง
 * - มี aria-label: ประกาศเป็น role="img" พร้อมชื่อที่ให้มา
 */
function createIcon(PhosphorComponent: PhosphorIcon): IconComponent {
  return function RenderedIcon({
    size = 20,
    color = 'currentColor',
    className,
    weight = 'regular',
    'aria-label': ariaLabel,
  }: IconProps) {
    if (ariaLabel) {
      return (
        <PhosphorComponent
          size={size}
          color={color}
          weight={weight}
          className={className}
          role="img"
          aria-label={ariaLabel}
        />
      );
    }
    return (
      <PhosphorComponent
        size={size}
        color={color}
        weight={weight}
        className={className}
        aria-hidden="true"
        focusable="false"
      />
    );
  };
}

export const Icons = {
  // คีย์เดิม 26 ตัว — คงชื่อเดิมไว้ทั้งหมด ย้ายไปใช้ไอคอนของ Phosphor
  Message: createIcon(ChatText),
  Lock: createIcon(Lock),
  Sun: createIcon(Sun),
  Moon: createIcon(Moon),
  DollarSign: createIcon(CurrencyDollar),
  TrendingUp: createIcon(TrendUp),
  Wallet: createIcon(Wallet),
  Home: createIcon(House),
  CreditCard: createIcon(CreditCard),
  PiggyBank: createIcon(PiggyBank),
  BarChart: createIcon(ChartBar),
  TrendingDown: createIcon(TrendDown),
  Plus: createIcon(Plus),
  Save: createIcon(FloppyDisk),
  Trash: createIcon(Trash),
  Edit: createIcon(PencilSimple),
  Settings: createIcon(GearSix),
  MoreHorizontal: createIcon(DotsThree),
  ChevronDown: createIcon(CaretDown),
  Check: createIcon(Check),
  Target: createIcon(Target),
  Calendar: createIcon(CalendarBlank),
  ChevronLeft: createIcon(CaretLeft),
  ChevronRight: createIcon(CaretRight),
  X: createIcon(X),
  AlertTriangle: createIcon(Warning),

  // คีย์ใหม่ 15 ตัว
  ArrowDown: createIcon(ArrowDown),
  ArrowUp: createIcon(ArrowUp),
  CheckCircle: createIcon(CheckCircle),
  XCircle: createIcon(XCircle),
  Circle: createIcon(Circle),
  Eye: createIcon(Eye),
  EyeSlash: createIcon(EyeSlash),
  PencilSimple: createIcon(PencilSimple),
  Confetti: createIcon(Confetti),
  ShieldCheck: createIcon(ShieldCheck),
  AirplaneTilt: createIcon(AirplaneTilt),
  BookOpen: createIcon(BookOpen),
  Car: createIcon(Car),
  FirstAidKit: createIcon(FirstAidKit),
  ChevronUp: createIcon(CaretUp),
} satisfies Record<string, IconComponent>;

export type IconKey = keyof typeof Icons;

export default Icons;
