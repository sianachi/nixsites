import type { ReactElement } from 'react';

import { useSessionStore } from '@nix/web-foundation/lib/session-store';
import { LandingPage } from './landing-page';

export default {
  title: 'Nix/Pages/Homepage',
  parameters: { layout: 'fullscreen' },
  beforeEach(): () => void {
    const previous = useSessionStore.getState();
    useSessionStore.setState({ status: 'anonymous', profile: null, error: null });
    return () => {
      useSessionStore.setState(previous);
    };
  },
};

export const WithDemo = {
  render: (): ReactElement => <LandingPage onSignIn={() => undefined} demo />,
};

export const WithoutDemo = {
  render: (): ReactElement => <LandingPage onSignIn={() => undefined} demo={false} />,
};
