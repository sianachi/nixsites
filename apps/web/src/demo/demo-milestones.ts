type DemoMilestone = 'start' | 'first-task-change';

/** A run lasts until the tab reloads. Only fixed milestone names leave the browser. */
export function createDemoMilestones(): (milestone: DemoMilestone) => void {
  const sent = new Set<DemoMilestone>();
  return (milestone) => {
    if (sent.has(milestone)) return;
    sent.add(milestone);
    void fetch('/demo/events/' + milestone, {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
    }).catch(() => undefined);
  };
}
