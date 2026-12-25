/* global process, URL, localStorage, console */
/* eslint-disable no-console -- a command-line script reports each capture as it goes */
// Capture the server-free demo in both themes on desktop and phone. Requires avifenc.
// Usage: pnpm --filter @nix/web capture:landing [comma-separated names] [baseUrl]
// Without a baseUrl the script starts its own dev server.
import { execFileSync, spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const only = process.argv[2] ? process.argv[2].split(',') : null;
const out = fileURLToPath(new URL('../public/landing/', import.meta.url));
await mkdir(out, { recursive: true });

/** The dev server this script started, if it was not given a baseUrl. */
let server = null;
async function startServer() {
  const port = await new Promise((resolve) => {
    const probe = createServer().listen(0, () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.on('exit', () => reject(new Error('the dev server stopped before it was ready')));
    server.stdout.on('data', (chunk) => {
      if (String(chunk).includes('Local:')) resolve(undefined);
    });
  });
  return `http://localhost:${port}`;
}
const baseUrl = process.argv[3] ?? (await startServer());

const DEVICES = {
  desktop: { suffix: '', viewport: { width: 1200, height: 760 }, scale: 1.5 },
  phone: { suffix: '-phone', viewport: { width: 390, height: 844 }, scale: 2, touch: true },
};

const browser = await chromium.launch();

/** The demo opened in one colour scheme on one device, with its banner and toasts kept out of frame. */
async function demoPage(colorScheme, device) {
  const page = await browser.newPage({
    viewport: device.viewport,
    deviceScaleFactor: device.scale,
    hasTouch: device.touch === true,
    isMobile: device.touch === true,
    colorScheme,
    reducedMotion: 'reduce',
  });
  await page.route('**/web-config.json', (route) =>
    route.fulfill({ json: { landing: true, demo: true } }),
  );
  await page.route('**/demo/events/*', (route) => route.fulfill({ status: 204 }));
  await page.addInitScript(() => {
    localStorage.removeItem('nix.theme');
    localStorage.setItem('nix.layout.demo-visitor.preferences-seen', '1');
  });
  await page.goto(`${baseUrl}/demo`);
  await page.waitForSelector('text=Press kit');
  await page.addStyleTag({
    content:
      'aside[aria-label="Demo"], [role="status"][data-toast], [data-toast] { display: none !important; }',
  });
  return page;
}

async function capture(scheme, deviceName) {
  const device = DEVICES[deviceName];
  const phone = deviceName === 'phone';
  const suffix = `${device.suffix}${scheme === 'dark' ? '-dark' : ''}`;
  const page = await demoPage(scheme, device);
  const shoot = async (name) => {
    if (only && !only.includes(name)) return;
    await page.mouse.move(0, 0);
    await page.waitForTimeout(500);
    const png = await page.screenshot();
    const file = `view-${name}${suffix}.avif`;
    execFileSync(
      'avifenc',
      ['-s', '7', '-q', '80', '--stdin', '--input-format', 'png', `${out}${file}`],
      { input: png },
    );
    console.log('captured', file);
  };
  const openInSidebar = async (name) => {
    if (phone) await page.getByRole('button', { name: 'Show the Explorer' }).click();
    await page.getByRole('button', { name, exact: true }).first().click();
  };
  const showView = (id) =>
    phone
      ? page.getByRole('combobox', { name: 'View', exact: true }).selectOption({ value: id })
      : page.getByRole('button', { name: id, exact: true }).click();

  // Give Homebase a recent note alongside the last board.
  await openInSidebar('Launch brief');
  await page.waitForSelector('text=500 beta sign-ups');
  await openInSidebar('Product launch');
  await page.getByText('Press kit', { exact: true }).first().waitFor();
  await page.getByRole('link', { name: 'Homebase', exact: true }).click();
  await page.getByRole('button', { name: /Continue Product launch Board/ }).waitFor();
  await shoot('homebase');

  if (!only || only.includes('search')) {
    await page.getByRole('button', { name: 'Search all workspaces' }).click();
    await page.getByRole('combobox', { name: 'Search all workspaces' }).fill('launch');
    await page.waitForSelector('[role="option"]:has-text("Launch video")');
    await shoot('search');
    await page.keyboard.press('Escape');
  }

  await openInSidebar('Product launch');
  await page.waitForSelector('text=Press kit');
  for (const view of [
    'board',
    'list',
    'calendar',
    'timeline',
    'sheet',
    'gallery',
    'checklist',
    'outline',
    'form',
    'smart',
    'drive',
    'guided',
    'custom',
  ]) {
    if (only && !only.includes(view)) continue;
    await showView(view);
    await shoot(view);
  }

  if (!only || only.includes('matrix')) {
    await openInSidebar('Priorities');
    await page.waitForSelector('text=Fix the leaking tap');
    await shoot('matrix');
  }

  if (!only || only.includes('habits')) {
    await openInSidebar('Habits');
    await page.getByRole('button', { name: 'Show week' }).click();
    await page.waitForSelector('text=Morning run');
    await shoot('habits');
  }

  await page.close();
}

try {
  for (const device of Object.keys(DEVICES)) {
    for (const scheme of ['light', 'dark']) await capture(scheme, device);
  }
} finally {
  await browser.close();
  server?.kill();
}
