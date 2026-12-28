/*
 * How big everything is, given the room and the number of opponents. A table
 * for three uses big cards; a table for eight on a small phone gets everything
 * that matters on screen by shrinking the opponents first.
 */

/** From roomy to cramped: big cards under a name, down to a single tight line. */
export type PanelLayout = 'main' | 'tile' | 'line' | 'row' | 'slim';

/** Heights include the gap to the next panel. */
export const PANEL_HEIGHT: Record<'line' | 'row' | 'slim', number> = { line: 82, row: 48, slim: 38 };
const SLOTS = 7;
const CONTROLS = 96;
const CAPTION = 28;
const GAP = 8;
/** The deck and the last cards need room on either side of the stage. */
const STAGE_SHARE = 0.36;

export interface TableLayout {
  arrangement: 'list' | 'top' | 'sides';
  opponents: PanelLayout;
  /** Width of the card on the stage. */
  stage: number;
  /** Largest width of my own panel. */
  own: number;
  /** Tighter header on my own panel. */
  tight: boolean;
}

/** Height of a panel with a header over seven cards. */
function cardPanel(width: number, header: number, padding: number, gap: number): number {
  const card = (width - 2 * padding - 2 - (SLOTS - 1) * gap) / SLOTS;
  return header + GAP + card * 1.4 + 2 * padding;
}

function listLayout(width: number, height: number, opponents: number): TableLayout {
  const tight = height < 700;
  const own = cardPanel(width, tight ? 38 : 48, tight ? 6 : 8, 4);
  const free = height - own - CONTROLS - 4 * GAP - CAPTION;
  const tile = cardPanel(width, 35, 12, 4) + 6;
  const options: { panel: PanelLayout; each: number; least: number }[] = [
    { panel: 'tile', each: tile, least: 96 },
    { panel: 'line', each: PANEL_HEIGHT.line, least: 96 },
    { panel: 'row', each: PANEL_HEIGHT.row, least: 84 },
    { panel: 'slim', each: PANEL_HEIGHT.slim, least: 56 },
  ];
  for (const { panel, each, least } of options) {
    const stage = Math.floor((free - opponents * each) / 1.4);
    if (stage >= least) return { arrangement: 'list', opponents: panel, stage: Math.min(stage, Math.round(width * STAGE_SHARE)), own: width, tight };
  }
  // Not everyone fits: the opponents scroll and the rest stays put.
  return { arrangement: 'list', opponents: 'slim', stage: 56, own: width, tight };
}

function wideLayout(width: number, height: number, opponents: number): TableLayout {
  const least = 110;
  const most = 240;
  if (opponents <= 3) {
    const each = Math.min(620, (width - (opponents - 1) * 20) / opponents);
    const tile = cardPanel(each, 35, 12, 4);
    for (const own of [720, 620, 520]) {
      const free = height - tile - cardPanel(own, 48, 12, 8) - CONTROLS - CAPTION - 60;
      const stage = Math.floor(free / 1.4);
      if (stage >= least) return { arrangement: 'top', opponents: 'tile', stage: Math.min(stage, most), own, tight: false };
    }
  }
  const middle = ((width - 40) * 1.5) / 3.5;
  const stage = Math.floor((height - cardPanel(middle, 48, 12, 8) - CONTROLS - CAPTION - 40) / 1.4);
  return {
    arrangement: 'sides',
    opponents: 'tile',
    stage: Math.max(84, Math.min(stage, most)),
    own: middle,
    tight: false,
  };
}

export function tableLayout(width: number, height: number, opponents: number): TableLayout {
  return width >= 960 ? wideLayout(width, height, opponents) : listLayout(Math.min(width, 640), height, opponents);
}
