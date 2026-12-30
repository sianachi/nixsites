import type { WorkspaceToolArgs } from '@nix/companion/tool-args';

export const approvalLabels = {
  list_items: 'List items',
  search: 'Search workspace',
  read_item: 'Read item',
  read_note: 'Read note',
  search_note: 'Search note',
  read_structure: 'Read structure',
  read_view: 'Read view',
  look: 'Look at canvas',
  read_canvas: 'Read canvas',
  edit_canvas: 'Draw on canvas',
  create_note: 'Create note',
  append_note: 'Add to note',
  replace_section: 'Apply section edit',
  replace_passage: 'Apply passage edit',
  rename_item: 'Rename item',
  move_item: 'Move item',
  set_properties: 'Update properties',
  trash_item: 'Move to trash',
  restore_item: 'Restore item',
  create_structured: 'Create item',
  add_view: 'Add view',
  create_entries: 'Create entries',
  add_fields: 'Add fields',
  edit_fields: 'Update fields',
  edit_form: 'Update form',
  update_view: 'Update view',
  remove_view: 'Remove view',
  set_recurrence: 'Update recurrence',
  build_blueprint: 'Build draft',
  workspace_link: 'Find workspace link',
  read_calendar: 'Read calendar',
  complete_task: 'Update task',
  remember: 'Save memory',
  find_action: 'Find action',
  run_action: 'Run action',
  web_search: 'Search the web',
  web_read: 'Read the page',
} satisfies Record<WorkspaceToolArgs['operation'], string>;

export function approvalLabel(args: WorkspaceToolArgs): string {
  if (args.operation === 'run_action') {
    if (args.query.trim() === 'CreateAutomation') return 'Save automation';
    if (args.query.trim() === 'UpdateAutomation') return 'Update automation';
  }
  return approvalLabels[args.operation];
}
