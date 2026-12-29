import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

const control =
  'h-10 any-pointer-coarse:h-11 rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(control, 'w-full min-w-0', className)} {...props} />;
}

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn(control, 'min-w-0 cursor-pointer pr-2', className)} {...props} />;
}

/** One of a few choices, side by side. */
export function Choices<T extends string>({ label, value, options, onChange, className }: {
  label: string;
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className="mb-1.5 text-sm font-semibold">{label}</legend>
      <div className="flex flex-wrap rounded-lg bg-muted p-1">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex min-h-9 flex-1 cursor-pointer any-pointer-coarse:min-h-11 items-center justify-center rounded-md px-2 text-sm font-semibold text-muted-foreground has-checked:bg-card has-checked:text-foreground has-checked:shadow-sm has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50"
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Toggle({ label, note, checked, onChange }: {
  label: string;
  note?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 any-pointer-coarse:min-h-11">
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className="mt-0.5 flex h-6 w-10 shrink-0 items-center rounded-full bg-input p-0.5 transition-colors peer-checked:bg-ring peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50 [&>span]:transition-transform peer-checked:[&>span]:translate-x-4"
      >
        <span className="size-5 rounded-full bg-card shadow" />
      </span>
      <span className="min-w-0">
        <span className="block text-sm leading-7 font-semibold">{label}</span>
        {note && <span className="block text-sm text-muted-foreground">{note}</span>}
      </span>
    </label>
  );
}
