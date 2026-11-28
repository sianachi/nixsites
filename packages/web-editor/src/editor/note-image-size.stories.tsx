import { useState, type ReactElement } from 'react';
import { NoteImageSize } from './note-image-size';

export default { title: 'Nix/Editor/Image size', parameters: { layout: 'padded' } };

function Example({ initialWidth }: { readonly initialWidth?: number }): ReactElement {
  const [width, setWidth] = useState<number | undefined>(initialWidth);
  const [alt, setAlt] = useState('');
  return <NoteImageSize width={width} alt={alt} onChange={setWidth} onAltChange={setAlt} />;
}

export const OriginalSize = { render: (): ReactElement => <Example /> };
export const Resized = { render: (): ReactElement => <Example initialWidth={320} /> };
