import { Select } from '@nix/ui';
import { type ChangeEvent, type ReactNode } from 'react';

import { type ControlProps } from './shell';
import { type PropertyInputDensity } from './types';

/** The select every choice editor draws: framed in the panel and on a card, bare in a table cell. */
export function ChoiceSelect(props: {
  readonly density: PropertyInputDensity;
  readonly control: ControlProps;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly children: ReactNode;
  readonly tabIndex?: number | undefined;
  readonly required?: boolean;
  readonly disabled?: boolean;
}): ReactNode {
  const { density, control, value, onChange, children, tabIndex, required, disabled } = props;
  const shared = {
    ...control,
    ...(tabIndex === undefined ? {} : { tabIndex }),
    value,
    required,
    disabled,
    onChange: (event: ChangeEvent<HTMLSelectElement>) => {
      onChange(event.target.value);
    },
  };

  return (
    <Select {...shared} density={density === 'cell' ? 'cell' : 'field'}>
      {children}
    </Select>
  );
}
