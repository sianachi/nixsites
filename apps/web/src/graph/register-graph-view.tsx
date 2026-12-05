import { Waypoints } from 'lucide-react';
import { lazy } from 'react';

import { registerViewKinds } from '@nix/web-views/core/view-kinds';

// Loaded when a graph view is first drawn: the drawing is large and most workspaces never use it.
const ItemGraphView = lazy(async () => ({
  default: (await import('./item-graph-view')).ItemGraphView,
}));
const GraphOptionsEditor = lazy(async () => ({
  default: (await import('./graph-options-editor')).GraphOptionsEditor,
}));

/**
 * The graph kind. It lives with the drawing in the app, because the drawing does, so the app's own
 * bootstrap registers it after the kinds that live in packages.
 */
export function registerGraphView(): void {
  registerViewKinds({
    kind: 'graph',
    label: 'Graph',
    icon: Waypoints,
    render: (props) => <ItemGraphView {...props} />,
    configures: [],
    chooses: [],
    configurationEditor: (props) => <GraphOptionsEditor {...props} />,
  });
}
