/**
 * The colours a document drawn for print uses.
 *
 * The shape is declared here and the values live in `@nix/design-tokens`, so this package owns what
 * a palette *is* and the token package stays the single place a colour is decided.
 */
export interface PrintPalette {
  readonly ink: string;
  readonly muted: string;
  readonly accentText: string;
  readonly accentFill: string;
  readonly surface: string;
  readonly divider: string;
  readonly calloutFill: string;
  readonly codeFill: string;
  readonly highlight: string;
}
