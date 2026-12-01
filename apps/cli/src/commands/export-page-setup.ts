import type { ExportPageSetup } from '@nix/api-client';
import { InvalidArgumentError, type Command } from 'commander';
import { z } from 'zod';

/** The page setup of a PDF or Word export, as the MCP tool takes it. Core validates the ranges too. */
export const exportPageSetupShape = {
  pageSize: z
    .string()
    .optional()
    .describe(
      'a3 a4 a5 a6 b4 b5 letter legal tabloid executive statement, the book trims 5x8 5.25x8 5.5x8.5 6x9 7x10 8.5x11 (inches), or custom with pageWidthMm and pageHeightMm. Default a4.',
    ),
  pageWidthMm: z.number().min(50).max(1500).optional(),
  pageHeightMm: z.number().min(50).max(1500).optional(),
  orientation: z.enum(['portrait', 'landscape']).optional(),
  margins: z.enum(['narrow', 'normal', 'wide', 'custom']).optional(),
  marginMm: z.number().min(5).max(100).optional().describe('With margins custom.'),
  mirrorMargins: z
    .boolean()
    .optional()
    .describe('A wider inner margin on facing pages, for binding.'),
  font: z.enum(['sans', 'serif', 'mono']).optional(),
  fontSizePt: z.number().min(8).max(16).optional(),
  lineHeight: z.number().min(1).max(2).optional(),
  includeTitle: z.boolean().optional(),
  includeProperties: z.boolean().optional(),
  pageNumbers: z.boolean().optional(),
  tableOfContents: z.boolean().optional(),
} as const;

const number = (name: string) => (value: string) => {
  const parsed = Number(value);
  if (value.trim() === '' || !Number.isFinite(parsed)) {
    throw new InvalidArgumentError(`${name} must be a number.`);
  }
  return parsed;
};

const oneOf = (name: string, allowed: readonly string[]) => (value: string) => {
  if (!allowed.includes(value)) {
    throw new InvalidArgumentError(`${name} must be one of: ${allowed.join(', ')}.`);
  }
  return value;
};

/** Adds the page setup flags shared by `nixctl export` and `nixctl note export`. */
export function addPageSetupOptions(command: Command): Command {
  return command
    .option('--page-size <size>', 'PDF/DOCX page size: a4, letter, 6x9, ... or custom (default a4)')
    .option('--page-width-mm <mm>', 'with --page-size custom', number('--page-width-mm'))
    .option('--page-height-mm <mm>', 'with --page-size custom', number('--page-height-mm'))
    .option(
      '--orientation <orientation>',
      'portrait | landscape',
      oneOf('--orientation', ['portrait', 'landscape']),
    )
    .option(
      '--margins <margins>',
      'narrow | normal | wide | custom',
      oneOf('--margins', ['narrow', 'normal', 'wide', 'custom']),
    )
    .option('--margin-mm <mm>', 'with --margins custom (5 to 100)', number('--margin-mm'))
    .option('--mirror-margins', 'a wider inner margin on facing pages (PDF)')
    .option('--font <font>', 'sans | serif | mono', oneOf('--font', ['sans', 'serif', 'mono']))
    .option('--font-size <pt>', 'body size in points, 8 to 16', number('--font-size'))
    .option('--line-height <ratio>', 'line height, 1.0 to 2.0', number('--line-height'))
    .option('--no-title', 'leave out the item title')
    .option('--no-properties', 'leave out the properties section')
    .option('--no-page-numbers', 'leave out page numbers')
    .option('--toc', 'add a table of contents (PDF)');
}

export interface PageSetupFlags {
  readonly pageSize?: string;
  readonly pageWidthMm?: number;
  readonly pageHeightMm?: number;
  readonly orientation?: string;
  readonly margins?: string;
  readonly marginMm?: number;
  readonly mirrorMargins?: boolean;
  readonly font?: string;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly title?: boolean;
  readonly properties?: boolean;
  readonly pageNumbers?: boolean;
  readonly toc?: boolean;
}

/** The request fields the flags name; a flag left off sends nothing, so the server's default applies. */
export function pageSetupFromFlags(flags: PageSetupFlags): ExportPageSetup {
  return {
    ...(flags.pageSize === undefined ? {} : { pageSize: flags.pageSize }),
    ...(flags.pageWidthMm === undefined ? {} : { pageWidthMm: flags.pageWidthMm }),
    ...(flags.pageHeightMm === undefined ? {} : { pageHeightMm: flags.pageHeightMm }),
    ...(flags.orientation === undefined
      ? {}
      : { orientation: flags.orientation as 'portrait' | 'landscape' }),
    ...(flags.margins === undefined
      ? {}
      : { margins: flags.margins as 'narrow' | 'normal' | 'wide' | 'custom' }),
    ...(flags.marginMm === undefined ? {} : { marginMm: flags.marginMm }),
    ...(flags.mirrorMargins === true ? { mirrorMargins: true } : {}),
    ...(flags.font === undefined ? {} : { font: flags.font as 'sans' | 'serif' | 'mono' }),
    ...(flags.fontSize === undefined ? {} : { fontSizePt: flags.fontSize }),
    ...(flags.lineHeight === undefined ? {} : { lineHeight: flags.lineHeight }),
    ...(flags.title === false ? { includeTitle: false } : {}),
    ...(flags.properties === false ? { includeProperties: false } : {}),
    ...(flags.pageNumbers === false ? { pageNumbers: false } : {}),
    ...(flags.toc === true ? { tableOfContents: true } : {}),
  };
}

/** The tool input with its unset fields dropped, so Core's defaults apply. */
export function compactPageSetup(input: Record<string, unknown>): ExportPageSetup {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as ExportPageSetup;
}
