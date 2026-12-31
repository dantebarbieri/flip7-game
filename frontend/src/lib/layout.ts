/*
 * How big everything is, given the room and the number of opponents. A table
 * for three uses big cards; a table for eight on a small phone gets everything
 * that matters on screen by shrinking the opponents first.
 */

/**
 * From roomy to cramped: big cards under a name, down to a single tight line.
 * `pair` is for panels too narrow for a name beside the cards.
 */
export type PanelLayout = 'main' | 'tile' | 'line' | 'row' | 'slim' | 'pair';

/** Heights include the gap to the next panel. */
export const PANEL_HEIGHT: Record<'line' | 'row' | 'slim' | 'pair', number> = { line: 84, row: 48, slim: 38, pair: 53.4 };
const SLOTS = 7;
/** Hit and Stay with a line below them. */
export const CONTROLS = 102;
const CAPTION = 28;
const GAP = 8;
/** The words under the stage. Large ones take two lines, and make the deck taller than the stage. */
const caption = (text: number) => (CAPTION + (text > LARGE_TEXT ? 22 : 0)) * text;
/** The smallest card on the stage. */
const LEAST = 56;
/** The deck and the last cards need room on either side of the stage. */
const STAGE_SHARE = 0.36;
/** Narrower panels, or large text, need the name on a line of its own. */
const NARROW = 336;
export const LARGE_TEXT = 1.15;
/** The other cards then get a line of their own as well. */
const EXTRAS = 46;
/** A phone on its side. */
const SHORT = 480;

export interface TableLayout {
  /** `split` puts the opponents and the stage beside my own line and the buttons. */
  arrangement: 'list' | 'split' | 'top' | 'sides';
  opponents: PanelLayout;
  /** Width of an opponent's panel. */
  panel: number;
  /** Width of a card in a compact panel. */
  slot: number;
  /** Width of the card on the stage. */
  stage: number;
  /** Largest width of my own panel. */
  own: number;
  /** Tighter header on my own panel. */
  tight: boolean;
  /** Below this height the table scrolls: nothing can shrink any further. */
  least: number;
}

interface Room {
  /** Height of whatever is below my own line. */
  controls?: number;
  /** Size of the text, where 1 is usual. */
  text?: number;
}

/** Height of a panel with a header over seven cards. */
function cardPanel(width: number, header: number, padding: { x: number; y: number }, gap: number, text: number): number {
  const card = (width - 2 * padding.x * text - 2 - (SLOTS - 1) * gap * text) / SLOTS;
  return header * text + GAP * text + (text > LARGE_TEXT ? EXTRAS : 0) + card * 1.4 + 2 * padding.y * text + 2;
}

const ownPanel = (width: number, tight: boolean, text: number) => cardPanel(width, tight ? 38 : 48, { x: 12, y: tight ? 6 : 8 }, 4, text);

/** The biggest opponents that leave the stage its least size. `free` is the height for both. */
function fit(width: number, free: number, opponents: number, text: number): Pick<TableLayout, 'opponents' | 'slot' | 'stage' | 'panel'> & { each: number } {
  const lineCard = Math.min(33, Math.floor((width - 26 * text - 32) / (SLOTS + 1)));
  const rowCard = width >= 400 ? 24 : 22;
  const line = { panel: 'line', slot: lineCard, each: PANEL_HEIGHT.line - (33 - lineCard) * 1.4 + 32 * (text - 1), least: 96 } as const;
  const pair = { panel: 'pair', slot: 21, each: PANEL_HEIGHT.pair + 22 * (text - 1) + (text > LARGE_TEXT ? 18 * text : 0), least: LEAST } as const;
  const options: { panel: PanelLayout; slot: number; each: number; least: number }[] = [
    { panel: 'tile', slot: 0, each: cardPanel(width, 35, { x: 12, y: 12 }, 4, text) + 6, least: 96 },
    ...(text > LARGE_TEXT ? [] : [line]),
    ...(width < NARROW || text > LARGE_TEXT
      ? [pair]
      : ([
          { panel: 'row', slot: rowCard, each: PANEL_HEIGHT.row, least: 84 },
          { panel: 'slim', slot: rowCard, each: PANEL_HEIGHT.slim, least: LEAST },
        ] as const)),
  ];
  for (const { panel, slot, each, least } of options) {
    const stage = Math.floor((free - opponents * each) / 1.4);
    if (stage >= least) return { opponents: panel, slot, each, stage: Math.min(stage, Math.round(width * STAGE_SHARE)), panel: width };
  }
  // Not everyone fits: the opponents scroll and the rest stays put.
  const { panel, slot, each } = options.at(-1)!;
  return { opponents: panel, slot, each, stage: LEAST, panel: width };
}

function listLayout(width: number, height: number, opponents: number, controls: number, text: number): TableLayout {
  const tight = height < 700;
  const rest = ownPanel(width, tight, text) + controls + 3 * GAP * text + caption(text);
  const { each, ...sizes } = fit(width, height - rest, opponents, text);
  // With large text, room around whoever is playing for the buttons over the edges of the list.
  const seen = text > LARGE_TEXT && opponents > 1 ? 1.75 * each : each;
  return { arrangement: 'list', ...sizes, own: width, tight, least: rest + seen + LEAST * 1.4 };
}

function splitLayout(width: number, height: number, opponents: number, controls: number, text: number): TableLayout {
  const column = Math.min(640, (width - 12) / 2);
  const rest = caption(text) + GAP * text;
  const { each, ...sizes } = fit(column, height - rest, opponents, text);
  const right = ownPanel(column, true, text) + GAP * text + controls;
  return { arrangement: 'split', ...sizes, own: column, tight: true, least: Math.max(right, rest + each + LEAST * 1.4) };
}

function wideLayout(width: number, height: number, opponents: number, controls: number): TableLayout {
  const least = 110;
  const most = 240;
  const big = (own: number) => cardPanel(own, 48, { x: 12, y: 12 }, 8, 1);
  if (opponents <= 3) {
    const each = Math.min(620, (width - (opponents - 1) * 20) / opponents);
    const tile = cardPanel(each, 35, { x: 12, y: 12 }, 4, 1);
    for (const own of [720, 620, 520]) {
      const rest = tile + big(own) + controls + CAPTION + 60;
      const stage = Math.floor((height - rest) / 1.4);
      if (stage >= least) {
        return { arrangement: 'top', opponents: 'tile', panel: each, slot: 0, stage: Math.min(stage, most), own, tight: false, least: rest + least * 1.4 };
      }
    }
  }
  const middle = ((width - 40) * 1.5) / 3.5;
  const side = (width - 40) / 3.5;
  const rest = big(middle) + controls + CAPTION + 40;
  const beside = Math.ceil(opponents / 2) * (cardPanel(side, 35, { x: 12, y: 12 }, 4, 1) + 16);
  return {
    arrangement: 'sides',
    opponents: 'tile',
    panel: side,
    slot: 0,
    stage: Math.max(84, Math.min(Math.floor((height - rest) / 1.4), most)),
    own: middle,
    tight: false,
    least: Math.max(beside, rest + 84 * 1.4),
  };
}

export function tableLayout(width: number, height: number, opponents: number, { controls = CONTROLS, text = 1 }: Room = {}): TableLayout {
  if (height < SHORT && width >= SHORT && width > height * 1.2) return splitLayout(width, height, opponents, controls, text);
  if (width >= 960) return wideLayout(width, height, opponents, controls);
  return listLayout(Math.min(width, 640), height, opponents, controls, text);
}
