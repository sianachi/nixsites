import { type ReactNode } from 'react';
import { TemplateImportPage } from '@nix/web-templates/templates/import/template-import-page';
import { TemplateLibraryProvider } from '@nix/web-templates/templates/template-library-context';
import { WorkspaceStory } from './workspace-story';

export default { title: 'Nix/Creation/Import template', parameters: { layout: 'fullscreen' } };

function Example(): ReactNode {
  return (
    <WorkspaceStory path="/templates/import">
      <TemplateLibraryProvider
        library={{
          status: 'ready',
          templates: [],
          capabilities: { canManage: true },
          error: null,
          reload: () => undefined,
        }}
      >
        <TemplateImportPage />
      </TemplateLibraryProvider>
    </WorkspaceStory>
  );
}

export const ChooseFile = { render: (): ReactNode => <Example /> };
export const DarkChooseFile = { ...ChooseFile, globals: { ground: 'dark' } };
