interface Indentation {
  /** Original selection, extended to the start of its first line only for the replacement. */
  start: number;
  from: number;
  to: number;
  end: number;
  native: boolean;
}

export interface IndentHistory {
  undo: Indentation[];
  redo: Indentation[];
}

function edit(
  field: HTMLTextAreaElement,
  action: 'insertText' | 'undo' | 'redo',
  text = '',
): boolean {
  try {
    if (field.ownerDocument.activeElement !== field) return false;
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- setRangeText alone discards the native typing history.
    return field.ownerDocument.execCommand(action, false, text);
  } catch {
    return false;
  }
}

function indent(chunk: string): string {
  // A selection ending at the next line's first column excludes that line.
  return '  ' + chunk.replace(/\n(?!$)/gu, '\n  ');
}

/** Keep offsets for consecutive Tab presses. Other input belongs to the browser. */
export function editIndent(
  field: HTMLTextAreaElement,
  history: IndentHistory,
  action: 'indent' | 'undo' | 'redo',
): string | null {
  const { value, selectionStart: from, selectionEnd: to } = field;
  const start = from === to ? from : value.slice(0, from).lastIndexOf('\n') + 1;
  const step =
    action === 'indent' ? { start, from, to, end: to, native: false } : history[action].pop();
  if (!step) return null;
  const undo = action === 'undo';
  const until = undo ? step.end : step.to;
  const chunk = value.slice(step.start, until);
  const replacement = undo ? chunk.slice(2).replace(/\n {2}/gu, '\n') : indent(chunk);
  const next = value.slice(0, step.start) + replacement + value.slice(until);
  if (action === 'indent') {
    history.redo.length = 0;
    step.end = step.start + replacement.length;
    field.setSelectionRange(step.start, step.to);
    step.native = edit(field, 'insertText', replacement);
  } else if (step.native) {
    edit(field, action);
  }
  // WebKit can combine typing and indentation into one native Undo. Restore the
  // requested boundary in that case, leaving ordinary typing in the native history.
  if (field.value !== next) {
    if (step.native) {
      field.select();
      edit(field, 'insertText', next);
    }
    if (field.value !== next) field.setRangeText(next, 0, field.value.length);
  }
  if (undo) history.redo.push(step);
  else history.undo.push(step);
  field.setSelectionRange(undo ? step.from : step.from + 2, undo ? step.to : step.end);
  return next;
}
