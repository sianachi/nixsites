// Development-only commands. Keep Playwright and fixture writes out of the installed CLI.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildProgram } from '../../../cli/src/index.ts';
import { address } from './actors.mjs';
import { seed } from './seed.mjs';

assert.ok(process.env.LAB);
process.chdir(process.env.LAB);
const lab = fs.readFileSync('navigation.id', 'utf8').trim();
assert.match(lab, /^[a-f0-9]{16}$/);
export const read = (name) => JSON.parse(fs.readFileSync(name, 'utf8'));
const program = buildProgram();

async function invoke(...args) {
  const save = process.stdout.write;
  let stdout = '';
  try {
    process.stdout.write = (chunk) => {
      stdout += chunk;
      return true;
    };
    await buildProgram()
      .exitOverride()
      .parseAsync(['--json', ...args], { from: 'user' });
    assert.ok(!process.exitCode, 'Failed nixctl ' + args.slice(0, 2).join(' '));
    return JSON.parse(stdout);
  } finally {
    process.stdout.write = save;
  }
}

const options = {
  viewport: { width: 1512, height: 982 },
  deviceScaleFactor: 1,
  locale: 'en-US',
  timezoneId: 'UTC',
};
async function login(browser, key, index = 0) {
  assert.match(key, /^[a-z][a-z0-9-]{0,31}$/);
  const host = read(key + '/host.json');
  assert.match(host.origin, /^http:\/\/127\.0\.0\.1:2518[0-9]$/);
  const ctx = await browser.newContext(options);
  try {
    const page = await ctx.newPage();
    // Check the unique marker on the same origin before entering synthetic credentials.
    const config = await page.goto(host.origin + '/web-config.json');
    assert.equal(config.url(), host.origin + '/web-config.json');
    const settings = await config.json();
    assert.equal(settings.release.version, 'lab-' + lab);
    assert.equal(settings.release.commit, key);
    await page.goto(host.origin + '/sign-in');
    await page.locator('input[type=email]').fill(address(index));
    await page.locator('input[type=password]').fill('nix-dev-password');
    const ready = page.waitForResponse(
      async (response) =>
        new URL(response.url()).pathname === '/auth/session' &&
        response.ok() &&
        (await response.json().catch(() => null))?.authenticated === true,
      { timeout: 20000 },
    );
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const session = await (await ready).json();
    assert.ok(session.accessToken);
    const cookies = (await ctx.cookies()).filter((c) => c.httpOnly);
    assert.ok(cookies.length);
    return {
      key,
      ...host,
      cookies,
      options,
      token: session.accessToken,
      expiresAt: Date.parse(session.expiresAt),
      subject: session.profile?.subject,
      // The frozen pre-change build is the only reference used by the lab.
      baseline: !read(key + '/contract.json').paths['/api/v1/me/bootstrap'],
    };
  } finally {
    await ctx.close();
  }
}

async function withBrowser(body) {
  const browser = await chromium.launch({ headless: true });
  try {
    await body(browser);
  } finally {
    await browser.close();
  }
}

program
  .command('seed <build>')
  .description('Prepare and verify two isolated synthetic workspaces')
  .action((key) =>
    withBrowser(async (browser) => {
      const { origin, token } = await login(browser, key);
      process.env.NIX_API_URL = origin;
      process.env.NIX_SESSION_TOKEN = token;
      await seed(invoke);
      fs.writeFileSync('fixture.ready', '232\n');
    }),
  );

program
  .command('compare <label> <control> <candidate> [rounds]')
  .option('--scenario <name>', 'Special fixture instead of the main journey')
  .option('--third <name>')
  .option('--trace-cpu')
  .option('--tail <ms>', 'Time to observe work after navigation', '5000')
  .option('--smoke <n>', 'Unscored warmup and smoke rounds', '7')
  .action((label, base, next, count = '30', opts) =>
    withBrowser(async (browser) => {
      const { compare } = await import('./compare.mjs');
      const targets = await Promise.all(
        [base, next, opts.third].filter(Boolean).map((k) => login(browser, k)),
      );
      const fixture = opts.scenario ? targets[0].fixture : 'items';
      if (opts.scenario) assert.ok(targets.every((t) => t.fixture === fixture));
      await compare(browser, read(fixture + '.json'), label, targets, Number(count), {
        ...opts,
        login,
      });
    }),
  );

program
  .command('audit <build>')
  .description(
    'Check synthetic browser rows and reconcile transport counts with the log of an isolated audit host',
  )
  .action((key) =>
    withBrowser(async (browser) => {
      const { journey } = await import('./journey.mjs');
      const { reconcile } = await import('./verify.mjs');
      const { setTimeout: pause } = await import('node:timers/promises');
      const target = await login(browser, key);
      const path = key + '/starts.log';
      await pause(800);
      const skip = fs.statSync(path).size;
      const result = await journey(browser, target, read('items.json'), 'audit', 0, 5000);
      await pause(800);
      const entries = fs.readFileSync(path).subarray(skip).toString().trim().split('\n');
      const checked = reconcile(
        result.results,
        [...result.checks.sockets, ...result.checks.sheetSockets],
        entries,
      );
      fs.writeFileSync(key + '-audit.json', JSON.stringify(checked, null, 2));
      console.log(
        'Reconciled',
        entries.length,
        'starts and upgrades across',
        Object.keys(checked).length,
        'routes',
      );
    }),
  );

program
  .command('pressure <scenario> <label> <control> <candidate>')
  .option('--third <name>')
  .option('--pilot')
  .action((scenario, label, control, candidate, opts) =>
    withBrowser(async (browser) => {
      const { pressure } = await import('./pressure.mjs');
      await pressure(
        browser,
        [control, candidate, opts.third].filter(Boolean),
        login,
        label,
        {
          ...read('items.json'),
          day: scenario === 'day' ? read('dayseed.json') : undefined,
          special: fs.existsSync('special.json') ? read('special.json') : undefined,
        },
        scenario,
        opts.pilot,
      );
    }),
  );

program
  .command('account <build>')
  .option('--extended')
  .action((key, opts) =>
    withBrowser(async (browser) => {
      const { account } = await import('./account.mjs');
      await account(browser, await login(browser, key), read('items.json'), opts.extended);
    }),
  );

program.command('landing <build>').action((key) =>
  withBrowser(async (browser) => {
    const { landing } = await import('./landing.mjs');
    await landing(browser, login, key, read('items.json'));
  }),
);

program.command('compatibility <build>').action((key) =>
  withBrowser(async (browser) => {
    const { compatibility } = await import('./compatibility.mjs');
    await compatibility(await login(browser, key), read('items.json'), invoke);
  }),
);

program.command('special <build>').action((key) =>
  withBrowser(async (browser) => {
    const { special } = await import('./special.mjs');
    await special(await login(browser, key));
  }),
);

program.command('item-pages <build>').action((key) =>
  withBrowser(async (browser) => {
    const target = await login(browser, key);
    const { verifyItemPages } = await import('./item-pages.mjs');
    assert.ok(['special', 'boundaries'].includes(target.fixture));
    await verifyItemPages(target, read(target.fixture + '.json'));
  }),
);

program.command('rapid <build>').action((key) =>
  withBrowser(async (browser) => {
    const { rapid } = await import('./rapid.mjs');
    await rapid(browser, await login(browser, key), read('items.json'));
  }),
);

program
  .command('idle <label> <control>')
  .option('--candidate <name>')
  .option('--third <name>')
  .option('--pilot')
  .option('--tabs <count>')
  .action((label, control, opts) =>
    withBrowser(async (browser) => {
      const { idle } = await import('./idle.mjs');
      await idle(
        browser,
        login,
        [control, opts.candidate, opts.third].filter(Boolean),
        read('items.json'),
        label,
        opts.pilot,
        Number(opts.tabs ?? 1),
      );
    }),
  );

program.command('boundaries <build>').action((key) =>
  withBrowser(async (browser) => {
    const target = await login(browser, key);
    assert.ok(['special', 'boundaries'].includes(target.fixture));
    const { boundaries } = await import('./boundaries.mjs');
    await boundaries(target, read(target.fixture + '.json'));
  }),
);

program
  .command('delivery <label> <control>')
  .option('--candidate <name>')
  .option('--third <name>')
  .option('--pilot')
  .option('--tabs <count>')
  .option('--revoke')
  .action((label, control, opts) =>
    withBrowser(async (browser) => {
      const { delivery } = await import('./delivery.mjs');
      await delivery(
        browser,
        login,
        [control, opts.candidate, opts.third].filter(Boolean),
        read('items.json'),
        label,
        opts.pilot,
        opts.revoke,
        Number(opts.tabs ?? 1),
      );
    }),
  );
program.command('dayseed').action(() =>
  withBrowser(async (browser) => {
    const { seedDay } = await import('./day.mjs');
    await seedDay(await login(browser, 'dayseed'), read('items.json'));
  }),
);
program.command('layouts <build>').action((key) =>
  withBrowser(async (browser) => {
    const { dayLayouts } = await import('./day.mjs');
    await dayLayouts(browser, await login(browser, key), read('dayseed.json'));
  }),
);
program.command('actors').action(() =>
  withBrowser(async (browser) => {
    const { actors } = await import('./actors.mjs');
    await actors(browser, login, read('items.json'));
  }),
);
await program.parseAsync(process.argv);
