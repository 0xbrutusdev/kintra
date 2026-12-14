/**
 * KINTRA UI primitives. Import from '@/components/ui'.
 * Button · IconButton · Badge · Card/CardHeader · Segmented · Modal · InfoPopover · Tip ·
 * Skeleton · Empty · ErrorState · Spinner · ProgressBar · Delta · Sparkline · CopyKey · Callout · Field
 */
'use client';

import { Dialog, Popover, Tooltip } from 'radix-ui';
import clsx from 'clsx';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Check, Copy, Info, Loader2, Minus, ShieldAlert, X } from 'lucide-react';
import { useId, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { shortKey, signedBps } from '@/lib/format';

export const cx = clsx;

// ---------- Button ----------

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'buy' | 'sell' | 'danger';
type ButtonSize = 'sm' | 'md' | 'lg';
const BTN: Record<ButtonVariant, string> = {
  primary: 'bg-iris text-ink hover:bg-iris-strong font-semibold shadow-[0_0_0_1px_#ffffff22_inset]',
  secondary: 'bg-surface-3 text-fg hover:bg-surface-4 border border-line-strong',
  ghost: 'text-muted hover:text-fg hover:bg-surface-2',
  buy: 'bg-up text-ink hover:brightness-110 font-semibold',
  sell: 'bg-down text-ink hover:brightness-110 font-semibold',
  danger: 'bg-down-wash text-down border border-down/40 hover:bg-down/20',
};
const BTN_SIZE: Record<ButtonSize, string> = { sm: 'h-7 px-2.5 text-xs gap-1.5', md: 'h-9 px-3.5 text-[13px] gap-2', lg: 'h-11 px-5 text-sm gap-2' };

export function Button({ variant = 'secondary', size = 'md', loading, className, children, disabled, ...p }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize; loading?: boolean }) {
  return (
    <button
      {...p}
      disabled={disabled || loading}
      className={cx('inline-flex items-center justify-center rounded-sm whitespace-nowrap transition-[background-color,filter,color] duration-150 disabled:opacity-45 select-none', BTN[variant], BTN_SIZE[size], className)}
    >
      {loading && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function IconButton({ label, className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Tip content={label}>
      <button {...p} aria-label={label} className={cx('inline-flex size-8 items-center justify-center rounded-sm text-muted hover:text-fg hover:bg-surface-2 transition-colors', className)}>
        {children}
      </button>
    </Tip>
  );
}

// ---------- Badge ----------

export type Tone = 'neutral' | 'iris' | 'up' | 'down' | 'warn' | 'info' | 'silver';
const TONE: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-muted border-line-strong',
  iris: 'bg-iris-wash text-iris-strong border-iris/30',
  up: 'bg-up-wash text-up border-up/30',
  down: 'bg-down-wash text-down border-down/30',
  warn: 'bg-warn-wash text-warn border-warn/30',
  info: 'bg-info-wash text-info border-info/30',
  silver: 'bg-[#c5c7d314] text-silver border-[#c5c7d340]',
};

export function Badge({ tone = 'neutral', icon, children, className, dashed, ...p }: HTMLAttributes<HTMLSpanElement> & { tone?: Tone; icon?: ReactNode; dashed?: boolean }) {
  return (
    <span {...p} className={cx('inline-flex items-center gap-1 rounded-xs border px-1.5 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap [&_svg]:size-3', dashed && 'border-dashed', TONE[tone], className)}>
      {icon}
      {children}
    </span>
  );
}

// ---------- Card ----------

export function Card({ className, children, ...p }: HTMLAttributes<HTMLDivElement>) {
  return <section {...p} className={cx('panel', className)}>{children}</section>;
}

export function CardHeader({ title, eyebrow, action, className }: { title?: ReactNode; eyebrow?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <header className={cx('flex items-center justify-between gap-3 px-4 pt-3.5 pb-2.5', className)}>
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow mb-1">{eyebrow}</div>}
        {title && <h2 className="text-[13.5px] font-semibold text-fg truncate">{title}</h2>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </header>
  );
}

// ---------- Segmented control (tabs) ----------

export function Segmented<T extends string>({ value, onChange, options, size = 'md', className, label }:
  { value: T; onChange: (v: T) => void; options: readonly { value: T; label: ReactNode }[]; size?: 'sm' | 'md'; className?: string; label: string }) {
  return (
    <div role="tablist" aria-label={label} className={cx('inline-flex max-w-full overflow-x-auto rounded-sm border border-line bg-surface-2 p-0.5 [scrollbar-width:none]', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
          className={cx('shrink-0 whitespace-nowrap rounded-[4px] font-medium transition-colors', size === 'sm' ? 'px-2 py-1 text-[11px]' : 'px-3 py-1.5 text-xs',
            o.value === value ? 'bg-surface-4 text-fg shadow-[0_0_0_1px_#ffffff10_inset]' : 'text-muted hover:text-fg')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------- Modal ----------

export function Modal({ open, onOpenChange, title, description, children, size = 'md', dismissable = true }:
  { open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; description?: ReactNode; children: ReactNode; size?: 'sm' | 'md' | 'lg'; dismissable?: boolean }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (o || dismissable) onOpenChange(o); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] animate-fade-in" />
        <Dialog.Content
          onInteractOutside={(e) => { if (!dismissable) e.preventDefault(); }}
          className={cx('fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100vw-24px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line-strong bg-surface-1 shadow-pop animate-fade-in',
            size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-2xl' : 'max-w-lg')}
        >
          <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
            <div>
              <Dialog.Title className="text-[15px] font-semibold">{title}</Dialog.Title>
              {description ? <Dialog.Description className="mt-1 text-xs text-muted">{description}</Dialog.Description> : <Dialog.Description className="sr-only">Dialog</Dialog.Description>}
            </div>
            {dismissable && (
              <Dialog.Close aria-label="Close" className="rounded-sm p-1 text-muted hover:bg-surface-3 hover:text-fg"><X className="size-4" /></Dialog.Close>
            )}
          </div>
          <div className="p-5">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ---------- Popover / Tooltip ----------

export function InfoPopover({ children, label = 'More information', className }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger aria-label={label} className={cx('inline-flex text-subtle hover:text-iris-strong transition-colors align-middle', className)}>
        <Info className="size-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} collisionPadding={12} className="z-[60] w-72 rounded-md border border-line-strong bg-surface-2 p-3 text-xs leading-relaxed text-silver shadow-pop animate-fade-in">
          {children}
          <Popover.Arrow className="fill-surface-2" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function Tip({ content, children }: { content: ReactNode; children: ReactNode }) {
  return (
    <Tooltip.Root delayDuration={250}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={6} collisionPadding={8} className="z-[70] max-w-xs rounded-sm border border-line-strong bg-surface-3 px-2 py-1 text-[11px] text-fg shadow-pop">
          {content}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
export const TooltipProvider = Tooltip.Provider;

// ---------- states ----------

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx('skeleton', className)} />;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 role="status" aria-label="Loading" className={cx('size-4 animate-spin text-muted', className)} />;
}

export function Empty({ title, children, icon, action }: { title: string; children?: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon && <div className="mb-1 text-subtle [&_svg]:size-6">{icon}</div>}
      <p className="text-sm font-medium text-silver">{title}</p>
      {children && <p className="max-w-sm text-xs leading-relaxed text-muted">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const e = error instanceof ApiError ? error : null;
  return (
    <div role="alert" className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <ShieldAlert className="size-6 text-down" aria-hidden />
      <p className="text-sm font-medium">{e?.code === 'NETWORK' ? 'API unreachable' : e?.code === 'NOT_FOUND' ? 'Not found' : 'Something went wrong'}</p>
      <p className="max-w-sm text-xs text-muted">{e?.message ?? (error as Error)?.message ?? 'Unknown error'}</p>
      {e?.requestId && <p className="num text-[10px] text-subtle">request {e.requestId}</p>}
      {retry && <Button size="sm" onClick={retry} className="mt-1">Retry</Button>}
    </div>
  );
}

export function Callout({ tone = 'info', title, children, className }: { tone?: 'info' | 'warn' | 'danger' | 'iris'; title?: ReactNode; children?: ReactNode; className?: string }) {
  const t = { info: 'border-info/30 bg-info-wash text-info', warn: 'border-warn/30 bg-warn-wash text-warn', danger: 'border-down/30 bg-down-wash text-down', iris: 'border-iris/30 bg-iris-wash text-iris-strong' }[tone];
  const Icon = tone === 'info' || tone === 'iris' ? Info : AlertTriangle;
  return (
    <div role={tone === 'danger' ? 'alert' : 'note'} className={cx('flex gap-2.5 rounded-md border px-3 py-2.5 text-xs leading-relaxed', t, className)}>
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <div className="min-w-0">
        {title && <div className="font-semibold">{title}</div>}
        {children && <div className="text-silver">{children}</div>}
      </div>
    </div>
  );
}

// ---------- data bits ----------

export function ProgressBar({ bps, tone = 'iris', className, label }: { bps: number; tone?: 'iris' | 'up' | 'warn'; className?: string; label: string }) {
  const pct = Math.max(0, Math.min(100, bps / 100));
  const c = { iris: 'bg-iris', up: 'bg-up', warn: 'bg-warn' }[tone];
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className={cx('h-1.5 w-full overflow-hidden rounded-full bg-surface-4', className)}>
      <div className={cx('h-full rounded-full transition-[width] duration-500', c)} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Signed change in bps with arrow + sign, so direction never relies on colour alone. */
export function Delta({ bps: v, className, digits = 2 }: { bps: number; className?: string; digits?: number }) {
  const Icon = v > 0 ? ArrowUpRight : v < 0 ? ArrowDownRight : Minus;
  return (
    <span className={cx('num inline-flex items-center gap-0.5', v > 0 ? 'text-up' : v < 0 ? 'text-down' : 'text-muted', className)}>
      <Icon className="size-3" aria-hidden />
      {signedBps(v, digits)}
    </span>
  );
}

export function Sparkline({ values, width = 96, height = 28, className, tone }: { values: number[]; width?: number; height?: number; className?: string; tone?: 'up' | 'down' | 'iris' }) {
  const uid = useId();
  if (values.length < 2) return <svg width={width} height={height} className={className} aria-hidden />;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * width, height - 2 - ((v - min) / span) * (height - 4)] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const t = tone ?? (values[values.length - 1]! >= values[0]! ? 'up' : 'down');
  const stroke = { up: 'var(--color-up)', down: 'var(--color-down)', iris: 'var(--color-iris)' }[t];
  const id = `sg-${t}-${uid.replace(/:/g, '')}`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={className} aria-hidden>
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={stroke} stopOpacity="0.28" /><stop offset="1" stopColor={stroke} stopOpacity="0" /></linearGradient></defs>
      <path d={`${d} L${width},${height} L0,${height} Z`} fill={`url(#${id})`} />
      <path d={d} fill="none" stroke={stroke} strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function CopyKey({ value, chars = 4, className }: { value: string; chars?: number; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      title={value}
      aria-label={`Copy ${value}`}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); void navigator.clipboard?.writeText(value); setDone(true); setTimeout(() => setDone(false), 1200); }}
      className={cx('num inline-flex items-center gap-1 text-xs text-muted hover:text-fg transition-colors', className)}
    >
      {shortKey(value, chars)}
      {done ? <Check className="size-3 text-up" aria-hidden /> : <Copy className="size-3 opacity-60" aria-hidden />}
    </button>
  );
}

export function Field({ label, hint, error, children, htmlFor }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div>
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <p role="alert" className="mt-1.5 text-[11px] text-down">{error}</p> : hint ? <p className="mt-1.5 text-[11px] text-subtle">{hint}</p> : null}
    </div>
  );
}

export function PageHeader({ eyebrow, title, children, action }: { eyebrow?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow mb-2">{eyebrow}</div>}
        <h1 className="display text-4xl sm:text-[44px] text-fg">{title}</h1>
        {children && <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{children}</p>}
      </div>
      {action && <div className="flex items-center gap-2">{action}</div>}
    </div>
  );
}
