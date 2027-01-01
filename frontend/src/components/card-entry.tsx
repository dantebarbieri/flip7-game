import { useRef, useState } from 'react';
import { engine } from '@/lib/engine';
import type { CardCode } from '@/types';

const palette = [...Array.from({ length: 13 }, (_, i) => String(i)), 'x2', '+2', '+4', '+6', '+8', '+10', 'second', 'freeze'];
export function parseCards(text: string) {
  const cards = text
    .trim()
    .toLowerCase()
    .split(/[\s,]+/) as CardCode[];
  if (cards.some((c) => !palette.includes(c))) return null;
  const numbers = new Set<string>();
  let bust = false;
  for (const card of cards) {
    if (bust || (numbers.size === 7 && /^\d/.test(card))) return null;
    if (/^\d/.test(card)) {
      bust = numbers.has(card);
      numbers.add(card);
    } else if (cards.indexOf(card) !== cards.lastIndexOf(card)) return null;
  }
  const frozen = cards.includes('freeze');
  const score = engine.score({ cards, status: bust ? 'busted' : 'stayed' });
  if (frozen && (bust || score.bonus)) return null;
  return { cards, points: score.total - score.bonus, bust, flip7: !!score.bonus, frozen, total: score.total };
}

export function CardEntry({
  label,
  value,
  save,
  advance,
  inputRef,
  detailed,
  toggle,
}: {
  label: string;
  value: string;
  save: (result: NonNullable<ReturnType<typeof parseCards>>) => void;
  advance: () => void;
  inputRef: (el: HTMLInputElement | null) => void;
  detailed: boolean;
  toggle: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState('');
  const result = parseCards(text);
  function open() {
    setText(value);
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.select();
  }
  return (
    <>
      {detailed && (
        <input
          ref={inputRef}
          readOnly
          className="w-full min-w-0 rounded border p-2"
          aria-label={`${label}: cards`}
          placeholder="Cards…"
          value={value}
          onClick={open}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              open();
            }
          }}
        />
      )}
      <button type="button" className="text-xs underline py-1" onClick={detailed ? toggle : open}>
        {detailed ? 'Quick points' : 'Enter cards'}
      </button>
      <dialog aria-label={label} ref={dialog} className="m-auto w-96 max-w-[95vw] rounded-xl bg-card p-4 text-foreground shadow-xl backdrop:bg-black/50">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!result) return;
            save(result);
            dialog.current?.close();
            requestAnimationFrame(advance);
          }}
        >
          <strong>{label}</strong>
          <p className="my-2">Type cards separated by spaces or tap below. Repeat a number to bust.</p>
          <input className="w-full rounded border p-2 text-base" aria-label="Cards" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="my-3 grid grid-cols-5 gap-1">
            {palette.map((c) => (
              <button className="rounded bg-muted py-3 text-xs" type="button" key={c} onClick={() => setText(`${text.trim()} ${c}`.trim())}>
                {c}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() =>
              setText(
                text
                  .trim()
                  .split(/[\s,]+/)
                  .slice(0, -1)
                  .join(' '),
              )
            }
          >
            Undo card
          </button>
          <p role="status" className="my-3 font-bold">
            {result
              ? `${result.total} points${result.bust ? ' · Bust' : result.flip7 ? ' · Flip 7' : ''}`
              : text
                ? 'Check the cards and order.'
                : 'Enter cards to score.'}
          </p>
          <div className="flex justify-between">
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button className="rounded bg-primary text-primary-foreground p-2 disabled:opacity-50" disabled={!result}>
              Save & next
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
