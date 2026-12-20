// Code installed at document start in the isolated Playwright context. All clocks are in the page.
export function instrumentation(overview) {
  const sel = (s) => document.querySelector(s);
  const contains = (node, txt) => !!node && node.textContent.includes(txt);
  const visible = (node) => {
    if (
      !node ||
      !node.isConnected ||
      !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      return false;
    const b = node.getBoundingClientRect();
    const x = Math.max(b.x, 0),
      right = Math.min(b.right, innerWidth),
      y = Math.max(b.y, 0),
      bottom = Math.min(b.bottom, innerHeight);
    if (x >= right || y >= bottom) return false;
    const hit = document.elementFromPoint(
      x + Math.min((right - x) / 2, 32),
      y + Math.min(10, (bottom - y) / 2),
    );
    return !!hit && (node.contains(hit) || hit.contains(node));
  };
  function present(s) {
    if (!s) return false;
    switch (s.kind) {
      case 'note': {
        const body = sel('main [aria-label="Note body"][contenteditable="true"]');
        return (
          !!body &&
          contains(body.firstElementChild, s.value + ' begins here.') &&
          contains(body.lastElementChild, 'End of ' + s.value + '.') &&
          visible(body.firstElementChild)
        );
      }
      case 'tree': {
        const row = sel('ul[aria-label="Items"] button[aria-label="Add inside ' + s.value + '"]');
        return (
          !!row &&
          !!sel('button[aria-label="Expand ' + s.parent + '"][aria-expanded=true]') &&
          visible(row.parentElement.querySelector('span.truncate') || row.parentElement)
        );
      }
      case 'sheet':
        return visible(
          sel('main [role="grid"][aria-rowcount="64"] [role="gridcell"][title="Atlas Task 01"]'),
        );
      case 'board': {
        const list = sel('main section[aria-label=Planned]');
        if (
          !list ||
          document.querySelectorAll('main section input[aria-label^="Select Atlas Task"]')
            .length !== 64
        )
          return false;
        const b = [...list.querySelectorAll('button')].find(
          (b) => b.textContent === 'Atlas Task 01',
        );
        return visible(b);
      }
      case 'list': {
        const table = sel('main table');
        return (
          !!table &&
          table.querySelectorAll('tbody tr').length >= 64 &&
          visible(
            [...table.querySelectorAll('tbody tr:first-child button')].find(
              (b) => b.textContent === 'Atlas Task 01',
            ),
          )
        );
      }
      case 'workspace': {
        const root = sel('ul[aria-label="Items"]');
        const label = [...(root?.querySelectorAll('span') || [])].find(
          (span) => span.textContent === s.value + ' Landing',
        );
        const home = sel('main');
        return (
          location.pathname === '/w/' + s.ws &&
          contains(home, s.name) &&
          contains(home, 'Start something') &&
          contains(root, s.value + ' Changelog') &&
          visible(label) &&
          visible(home.querySelector('h1'))
        );
      }
    }
    return false;
  }
  performance.setResourceTimingBufferSize(30000);
  const tasks = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push([e.startTime, e.duration]);
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    /* Long-task observation is optional in older browsers. */
  }
  const active = { spec: null, results: [], done: null, armed: null };
  function start(spec, time, dispatch) {
    const r = { action: spec.action, start: time, dispatch, frames: 0 };
    active.spec = spec;
    active.results.push(r);
    const loop = () => {
      r.frames++;
      if (present(spec)) {
        if (r.ready === undefined) r.ready = performance.now();
        else {
          r.painted = performance.now();
          r.ms = r.painted - r.start;
          active.spec = null;
          active.resolve?.(r.ms);
          active.resolve = null;
          return;
        }
      } else {
        delete r.ready;
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  const next = () => {
    active.done = new Promise((resolve) => (active.resolve = resolve));
  };
  next();
  start({ kind: 'note', action: 'launch', value: overview }, 0, 0);
  window.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted || !active.armed) return;
      const s = active.armed;
      active.armed = null;
      const now = performance.now();
      start(s, e.timeStamp, now);
    },
    true,
  );
  window.navigationLab = {
    arm(spec) {
      if (active.spec || active.armed) throw Error('Overlapping steps');
      if (present(spec)) throw Error('Already satisfied ' + spec.action);
      next();
      active.armed = spec;
    },
    result: (ms) =>
      new Promise((res, rej) => {
        const timer = setTimeout(
          () =>
            rej(
              Error(
                'Missing content after ' + ms + 'ms ' + JSON.stringify(active.spec || active.armed),
              ),
            ),
          ms,
        );
        active.done.then((n) => {
          clearTimeout(timer);
          res(n);
        });
      }),
    collect() {
      const res = performance.getEntriesByType('resource');
      const special = (e) => /^\/(api|auth|collab)\//.test(new URL(e.name).pathname);
      const network = res.filter(special);
      const asset = res.filter((e) => !special(e));
      const round = (x) => Math.round(x * 10) / 10;
      const results = active.results.map((r, i) => {
        const stop = active.results[i + 1]?.start || performance.now();
        const scope = network.filter((e) => e.startTime >= r.start && e.startTime < stop);
        const ended = scope.filter((e) => e.responseEnd <= r.painted && e.responseStart > 0);
        const busy = tasks
          .filter(([t, d]) => t < r.painted && t + d > r.start)
          .reduce((a, [t, d]) => a + Math.min(t + d, r.painted) - Math.max(t, r.start), 0);
        return {
          action: r.action,
          start: r.start,
          ms: round(r.ms),
          ready: round(r.ready - r.start),
          dispatch: round(r.dispatch - r.start),
          frames: r.frames,
          longTaskMs: round(busy),
          requests: scope.length,
          completed: ended.length,
          lastResponse: round(Math.max(0, ...ended.map((e) => e.responseEnd - r.start))),
          slowestRequest: round(Math.max(0, ...ended.map((e) => e.duration))),
          ttfb: round(Math.max(0, ...ended.map((e) => e.responseStart - e.startTime))),
          resources: scope.map((e) => ({
            path: new URL(e.name).pathname.replace(/[a-f0-9-]{32,}/gi, '{id}'),
            offset: round(e.startTime - r.start),
            duration: round(e.duration),
            ttfb: e.responseStart ? round(e.responseStart - e.startTime) : null,
            status: e.responseStatus || 0,
            bytes: e.encodedBodySize,
            transfer: e.transferSize,
            decoded: e.decodedBodySize,
            before: ended.includes(e),
          })),
        };
      });
      return {
        timeOrigin: performance.timeOrigin,
        elapsed: performance.now(),
        results,
        assets: {
          count: asset.length,
          transfer: asset.reduce((n, e) => n + e.transferSize, 0),
          encoded: asset.reduce((n, e) => n + e.encodedBodySize, 0),
          decoded: asset.reduce((n, e) => n + e.decodedBodySize, 0),
          scripts: asset.filter((e) => e.initiatorType === 'script').length,
        },
        nav: performance.getEntriesByType('navigation').map((n) => ({
          ttfb: round(n.responseStart),
          dcl: round(n.domContentLoadedEventEnd),
          load: round(n.loadEventEnd),
        }))[0],
      };
    },
  };
}
