import type { ExportPageSetup } from '@nix/api-client';
import { browserStorage, readStoredJson } from '@nix/web-foundation/lib/browser-storage';
import { z } from 'zod';

/** What the export dialog's Page setup group edits; numbers stay text until they are sent. */
export interface PageSetup {
  readonly pageSize: string;
  readonly widthMm: string;
  readonly heightMm: string;
  readonly orientation: 'portrait' | 'landscape';
  readonly margins: 'narrow' | 'normal' | 'wide' | 'custom';
  readonly marginMm: string;
  readonly mirrorMargins: boolean;
  readonly font: 'sans' | 'serif' | 'mono';
  readonly fontSizePt: string;
  readonly includeTitle: boolean;
  readonly includeProperties: boolean;
  readonly pageNumbers: boolean;
  readonly tableOfContents: boolean;
}

export const DEFAULT_PAGE_SETUP: PageSetup = {
  pageSize: 'a4',
  widthMm: '210',
  heightMm: '297',
  orientation: 'portrait',
  margins: 'normal',
  marginMm: '18',
  mirrorMargins: false,
  font: 'sans',
  fontSizePt: '11',
  includeTitle: true,
  includeProperties: true,
  pageNumbers: true,
  tableOfContents: false,
};

export const STANDARD_PAGE_SIZES: readonly (readonly [string, string])[] = [
  ['a3', 'A3'],
  ['a4', 'A4'],
  ['a5', 'A5'],
  ['a6', 'A6'],
  ['b4', 'B4'],
  ['b5', 'B5'],
  ['letter', 'Letter'],
  ['legal', 'Legal'],
  ['tabloid', 'Tabloid'],
  ['executive', 'Executive'],
  ['statement', 'Statement'],
];

export const BOOK_PAGE_SIZES: readonly (readonly [string, string])[] = [
  ['5x8', '5 × 8 in'],
  ['5.25x8', '5.25 × 8 in'],
  ['5.5x8.5', '5.5 × 8.5 in'],
  ['6x9', '6 × 9 in'],
  ['7x10', '7 × 10 in'],
  ['8.5x11', '8.5 × 11 in'],
];

const number = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));
const within = (value: number, low: number, high: number): boolean => value >= low && value <= high;

/** The first thing wrong with the setup, in plain words, or null. */
export function pageSetupError(setup: PageSetup): string | null {
  if (
    setup.pageSize === 'custom' &&
    !(within(number(setup.widthMm), 50, 1500) && within(number(setup.heightMm), 50, 1500))
  ) {
    return 'A custom page needs a width and a height between 50 and 1500 mm.';
  }
  if (setup.margins === 'custom' && !within(number(setup.marginMm), 5, 100)) {
    return 'Margins must be between 5 and 100 mm.';
  }
  return within(number(setup.fontSizePt), 8, 16) ? null : 'Font size must be between 8 and 16 pt.';
}

/** Only what differs from the defaults, so an untouched dialog sends the request it always did. */
export function pageSetupRequest(setup: PageSetup, format: string): ExportPageSetup {
  if (format !== 'pdf' && format !== 'docx') return {};
  const d = DEFAULT_PAGE_SETUP;
  const request: Record<string, string | number | boolean> = {};
  if (setup.pageSize !== d.pageSize) request.pageSize = setup.pageSize;
  if (setup.pageSize === 'custom') {
    request.pageWidthMm = number(setup.widthMm);
    request.pageHeightMm = number(setup.heightMm);
  }
  if (setup.orientation !== d.orientation) request.orientation = setup.orientation;
  if (setup.margins !== d.margins) request.margins = setup.margins;
  if (setup.margins === 'custom') request.marginMm = number(setup.marginMm);
  if (setup.font !== d.font) request.font = setup.font;
  if (setup.fontSizePt !== d.fontSizePt) request.fontSizePt = number(setup.fontSizePt);
  if (!setup.includeTitle) request.includeTitle = false;
  if (!setup.includeProperties) request.includeProperties = false;
  if (!setup.pageNumbers) request.pageNumbers = false;
  if (format === 'pdf') {
    if (setup.mirrorMargins) request.mirrorMargins = true;
    if (setup.tableOfContents) request.tableOfContents = true;
  }
  return request;
}

/** The setup in a few words, shown beside the closed Page setup control. */
export function pageSetupSummary(setup: PageSetup): string {
  const size =
    setup.pageSize === 'custom'
      ? `${setup.widthMm} × ${setup.heightMm} mm`
      : `${[...STANDARD_PAGE_SIZES, ...BOOK_PAGE_SIZES].find(([value]) => value === setup.pageSize)?.[1] ?? setup.pageSize}, ${setup.orientation}`;
  const margins =
    setup.margins === 'custom' ? `${setup.marginMm} mm margins` : `${setup.margins} margins`;
  return `${size}, ${margins}, ${setup.font} ${setup.fontSizePt} pt`;
}

/** What the last export on this browser used, so the dialog opens the way it was left. */
export interface ExportChoices {
  readonly format: string | null;
  readonly includeComments: boolean;
  readonly setup: PageSetup;
}

const CHOICES_KEY = 'nix.export.choices';

const choicesSchema = z.object({
  format: z.string().nullable(),
  includeComments: z.boolean(),
  setup: z.object({
    pageSize: z.string(),
    widthMm: z.string(),
    heightMm: z.string(),
    orientation: z.enum(['portrait', 'landscape']),
    margins: z.enum(['narrow', 'normal', 'wide', 'custom']),
    marginMm: z.string(),
    mirrorMargins: z.boolean(),
    font: z.enum(['sans', 'serif', 'mono']),
    fontSizePt: z.string(),
    includeTitle: z.boolean(),
    includeProperties: z.boolean(),
    pageNumbers: z.boolean(),
    tableOfContents: z.boolean(),
  }),
});

export function readExportChoices(): ExportChoices {
  return readStoredJson(browserStorage(), CHOICES_KEY, choicesSchema, {
    format: null,
    includeComments: false,
    setup: DEFAULT_PAGE_SETUP,
  });
}

export function clearExportChoices(): void {
  browserStorage()?.removeItem(CHOICES_KEY);
}

export function rememberExportChoices(choices: ExportChoices): void {
  try {
    browserStorage()?.setItem(CHOICES_KEY, JSON.stringify(choices));
  } catch {
    // A full or blocked store only costs the convenience.
  }
}
