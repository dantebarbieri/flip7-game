import type { ReactNode } from 'react';
import { Dialog as Primitive } from 'radix-ui';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** As wide as its content, for tables. */
  wide?: boolean;
  children: ReactNode;
}

/** A sheet from the bottom on a phone, a centered box on anything wider. */
export default function Dialog({ open, onOpenChange, title, description, wide, children }: DialogProps) {
  return (
    <Primitive.Root open={open} onOpenChange={onOpenChange}>
      <Primitive.Portal>
        <Primitive.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Primitive.Content
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 flex max-h-[min(88dvh,calc(100dvh-env(safe-area-inset-top)-0.5rem))] flex-col rounded-t-2xl border bg-card text-card-foreground shadow-xl outline-none sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl',
            wide ? 'sm:w-max sm:max-w-[min(92vw,72rem)] sm:min-w-[min(92vw,34rem)]' : 'sm:w-[min(92vw,34rem)]',
          )}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="flex shrink-0 items-start gap-3 pt-4 pr-[max(1.25rem,env(safe-area-inset-right))] pb-2 pl-[max(1.25rem,env(safe-area-inset-left))]">
            {/* Names can fill several lines, and the rest needs room too. */}
            <div className="max-h-[35dvh] min-w-0 overflow-y-auto wrap-anywhere">
              <Primitive.Title className="font-display text-xl">{title}</Primitive.Title>
              {description && (
                <Primitive.Description className="mt-1 text-sm text-muted-foreground">{description}</Primitive.Description>
              )}
            </div>
            <Primitive.Close asChild>
              <Button variant="ghost" size="icon" className="-mr-2 ml-auto" aria-label="Close">
                <X />
              </Button>
            </Primitive.Close>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain pt-1 pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))]">{children}</div>
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
