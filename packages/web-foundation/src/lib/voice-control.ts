type Control = HTMLButtonElement | HTMLSelectElement;
type Label = string | { group: string; option: string };
const controls = new Map<Control, Label>();

/** Only app-owned, non-mutating actions opt in. Markup in notes cannot register a control. */
export function voiceControl<T extends Control>(label: Label, forwarded?: { current: T | null }) {
  return (node: T | null): (() => void) | undefined => {
    if (!node) return;
    if (forwarded) forwarded.current = node;
    controls.set(node, label);
    return () => {
      controls.delete(node);
      if (forwarded?.current === node) forwarded.current = null;
    };
  };
}

function visible(node: Control): boolean {
  if (
    !node.isConnected ||
    node.matches(':disabled') ||
    node.closest(
      '[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[contenteditable="true"]',
    )
  )
    return false;
  if (
    typeof node.checkVisibility === 'function' &&
    !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  )
    return false;
  const box = node.getBoundingClientRect();
  const left = Math.max(0, box.left);
  const right = Math.min(innerWidth, box.right);
  const top = Math.max(0, box.top);
  const bottom = Math.min(innerHeight, box.bottom);
  return (
    left < right &&
    top < bottom &&
    node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
  );
}

function normalize(label: string) {
  return label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function activateVoiceControl(label: string, option: string): boolean {
  if (document.hidden) return false;
  // A segmented choice has the same group and option as its compact select.
  // Pressing the individual button by its own label also works.
  const matches = [...controls].filter(([node, name]) => {
    if (typeof name === 'string') return normalize(name) === normalize(label) && visible(node);
    if (!(node instanceof HTMLButtonElement)) return false;
    return (
      (!option || normalize(name.group) === normalize(label)) &&
      normalize(name.option) === normalize(option || label) &&
      visible(node)
    );
  });
  const [target, name] = matches[0] ?? [];
  if (!target || matches.length !== 1) return false;
  if (target instanceof HTMLButtonElement) {
    if ((option && typeof name === 'string') || target.type !== 'button') return false;
    target.click();
    return true;
  }
  if (!option || target.multiple) return false;
  const options = [...target.options].filter(
    (entry) =>
      !entry.matches(':disabled') &&
      !entry.closest('[hidden],optgroup[disabled]') &&
      normalize(entry.label.replace(/ \(default\)$/u, '')) === normalize(option),
  );
  const choice = options[0];
  if (options.length !== 1 || !choice) return false;
  target.selectedIndex = choice.index;
  target.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
