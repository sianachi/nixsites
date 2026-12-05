import { Button, Checkbox, Field, Input, Select, Text } from '@nix/ui';
import { useState, type ReactNode } from 'react';

import {
  BOOK_PAGE_SIZES,
  STANDARD_PAGE_SIZES,
  pageSetupSummary,
  type PageSetup,
} from './page-setup';

export interface PageSetupFieldsProps {
  readonly setup: PageSetup;
  readonly format: string;
  readonly error: string | null;
  readonly onChange: (setup: PageSetup) => void;
}

/**
 * The Page setup group of the export dialog, for PDF and Word. Closed until asked for: most exports
 * keep the setup they had, so the closed control says what that is.
 */
export function PageSetupFields({
  setup,
  format,
  error,
  onChange,
}: PageSetupFieldsProps): ReactNode {
  const set = (change: Partial<PageSetup>): void => {
    onChange({ ...setup, ...change });
  };
  const pdf = format === 'pdf';
  const [opened, setOpened] = useState(false);
  // A setup that blocks the export is never hidden behind the closed control.
  const shown = opened || error !== null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          aria-expanded={shown}
          onClick={() => {
            setOpened(!shown);
          }}
        >
          Page setup
        </Button>
        <Text as="span" variant="note" tone="muted">
          {pageSetupSummary(setup)}
        </Text>
      </div>
      {shown ? <SetupControls setup={setup} pdf={pdf} set={set} /> : null}
      {error === null ? null : (
        <Text as="p" variant="note" tone="muted" role="alert">
          {error}
        </Text>
      )}
    </div>
  );
}

function SetupControls({
  setup,
  pdf,
  set,
}: {
  readonly setup: PageSetup;
  readonly pdf: boolean;
  readonly set: (change: Partial<PageSetup>) => void;
}): ReactNode {
  return (
    <fieldset aria-label="Page setup" className="flex min-w-0 flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Page size">
          {(control) => (
            <Select
              {...control}
              value={setup.pageSize}
              onChange={(event) => {
                set({ pageSize: event.target.value });
              }}
            >
              <optgroup label="Standard">
                {STANDARD_PAGE_SIZES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Book">
                {BOOK_PAGE_SIZES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </optgroup>
              <option value="custom">Custom</option>
            </Select>
          )}
        </Field>
        <Field label="Orientation">
          {(control) => (
            <Select
              {...control}
              value={setup.orientation}
              disabled={setup.pageSize === 'custom'}
              onChange={(event) => {
                set({ orientation: event.target.value === 'landscape' ? 'landscape' : 'portrait' });
              }}
            >
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </Select>
          )}
        </Field>
        {setup.pageSize === 'custom' ? (
          <>
            <Field label="Width (mm)">
              {(control) => (
                <Input
                  {...control}
                  type="number"
                  min={50}
                  max={1500}
                  value={setup.widthMm}
                  onChange={(event) => {
                    set({ widthMm: event.target.value });
                  }}
                />
              )}
            </Field>
            <Field label="Height (mm)">
              {(control) => (
                <Input
                  {...control}
                  type="number"
                  min={50}
                  max={1500}
                  value={setup.heightMm}
                  onChange={(event) => {
                    set({ heightMm: event.target.value });
                  }}
                />
              )}
            </Field>
          </>
        ) : null}
        <Field label="Margins">
          {(control) => (
            <Select
              {...control}
              value={setup.margins}
              onChange={(event) => {
                const value = event.target.value;
                set({
                  margins:
                    value === 'narrow' || value === 'wide' || value === 'custom' ? value : 'normal',
                });
              }}
            >
              <option value="narrow">Narrow</option>
              <option value="normal">Normal</option>
              <option value="wide">Wide</option>
              <option value="custom">Custom</option>
            </Select>
          )}
        </Field>
        {setup.margins === 'custom' ? (
          <Field label="Margin (mm)">
            {(control) => (
              <Input
                {...control}
                type="number"
                min={5}
                max={100}
                value={setup.marginMm}
                onChange={(event) => {
                  set({ marginMm: event.target.value });
                }}
              />
            )}
          </Field>
        ) : null}
        <Field label="Font">
          {(control) => (
            <Select
              {...control}
              value={setup.font}
              onChange={(event) => {
                const value = event.target.value;
                set({ font: value === 'serif' || value === 'mono' ? value : 'sans' });
              }}
            >
              <option value="sans">Sans</option>
              <option value="serif">Serif</option>
              <option value="mono">Mono</option>
            </Select>
          )}
        </Field>
        <Field label="Font size (pt)">
          {(control) => (
            <Input
              {...control}
              type="number"
              min={8}
              max={16}
              step={0.5}
              value={setup.fontSizePt}
              onChange={(event) => {
                set({ fontSizePt: event.target.value });
              }}
            />
          )}
        </Field>
      </div>
      <Checkbox
        label="Include the title"
        checked={setup.includeTitle}
        onChange={(event) => {
          set({ includeTitle: event.target.checked });
        }}
      />
      <Checkbox
        label="Include properties"
        checked={setup.includeProperties}
        onChange={(event) => {
          set({ includeProperties: event.target.checked });
        }}
      />
      <Checkbox
        label="Page numbers"
        checked={setup.pageNumbers}
        onChange={(event) => {
          set({ pageNumbers: event.target.checked });
        }}
      />
      {pdf ? (
        <>
          <Checkbox
            label="Table of contents"
            checked={setup.tableOfContents}
            onChange={(event) => {
              set({ tableOfContents: event.target.checked });
            }}
          />
          <Checkbox
            label="Wider inner margin for binding"
            checked={setup.mirrorMargins}
            onChange={(event) => {
              set({ mirrorMargins: event.target.checked });
            }}
          />
        </>
      ) : null}
    </fieldset>
  );
}
