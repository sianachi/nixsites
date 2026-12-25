/* global process, URL, localStorage, document, console */
/* eslint-disable no-console -- a command-line script reports each recording as it goes */
// Records the homepage's looping GIFs from the server-free demo, so they show the real interface
// and can be retaken whenever it changes. Each recording is a handful of screenshots taken while
// the script uses the demo, joined by ffmpeg; the still is written by cwebp (both must be on PATH):
//   <name>.gif and <name>-still.webp on a desktop (1200x760, including Explorer), and
//   <name>-phone.gif and <name>-phone-still.webp on a phone (390x844),
// each in the light and the dark colour scheme (<name>-dark.gif, <name>-phone-dark.gif, ...).
//
// Usage: pnpm --filter @nix/web capture:landing-gifs [names] [baseUrl]
// With no baseUrl it starts the web dev server on a free port and stops it when done.
// `names` is an optional comma-separated list of recordings to retake (note, pet, artifact,
// graph, chart).
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const only = process.argv[2] ? process.argv[2].split(',') : null;
const out = fileURLToPath(new URL('../public/landing/', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'nix-landing-gifs-'));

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
  desktop: { suffix: '', viewport: { width: 1200, height: 760 } },
  phone: { suffix: '-phone', viewport: { width: 390, height: 844 }, touch: true },
};

const browser = await chromium.launch();

/** Every hold is cut to this share of its written length: the loops are glanced at, not read. */
const PACE = 0.55;

/** One recording on one device: `shoot(seconds)` adds the screen as it is now, held that long. */
async function record(name, deviceName, scheme, scene) {
  const device = DEVICES[deviceName];
  const phone = deviceName === 'phone';
  const page = await browser.newPage({
    viewport: device.viewport,
    deviceScaleFactor: 1,
    hasTouch: device.touch === true,
    isMobile: device.touch === true,
    colorScheme: scheme,
    reducedMotion: 'reduce',
  });
  await page.route('**/web-config.json', (route) =>
    route.fulfill({ json: { landing: true, demo: true } }),
  );
  await page.route('**/demo/events/*', (route) => route.fulfill({ status: 204 }));
  await page.addInitScript(() => {
    localStorage.removeItem('nix.theme');
  });
  await page.goto(`${baseUrl}/demo`);
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await page.addStyleTag({
    content:
      'aside[aria-label="Demo"], #nix-status-line, [data-toast] { display: none !important; }',
  });
  const label = `${name}${device.suffix}${scheme === 'dark' ? '-dark' : ''}`;
  const frames = [];
  const shoot = async (seconds) => {
    await page.waitForTimeout(350);
    const path = join(scratch, `${label}-${String(frames.length)}.png`);
    await page.screenshot({ path });
    frames.push({ path, seconds: seconds * PACE });
  };
  const tools = {
    page,
    phone,
    shoot,
    openInSidebar: async (name) => {
      if (phone) await page.getByRole('button', { name: 'Show the Explorer' }).click();
      await page.getByRole('button', { name, exact: true }).first().click();
      await page.mouse.move(0, 0);
    },
    // Types into a field a few characters at a time, with a frame after each burst.
    typeInto: async (field, text, bursts = 3) => {
      const size = Math.ceil(text.length / bursts);
      for (let at = 0; at < text.length; at += size) {
        await field.pressSequentially(text.slice(at, at + size));
        await shoot(0.35);
      }
    },
  };
  await scene(tools);
  await page.close();

  // ffmpeg's concat list: each frame held for its time, the last named twice so its time counts.
  const last = frames[frames.length - 1];
  const list = [...frames, last]
    .map((frame) => `file '${frame.path}'\nduration ${String(frame.seconds)}`)
    .join('\n');
  const listPath = join(scratch, `${label}.txt`);
  await writeFile(listPath, list);
  const target = `${out}${label}`;
  const quiet = ['-y', '-loglevel', 'error'];
  execFileSync('ffmpeg', [
    ...quiet,
    ...['-f', 'concat', '-safe', '0', '-i', listPath],
    ...['-vf', 'split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none'],
    ...['-fps_mode', 'vfr', `${target}.gif`],
  ]);
  execFileSync('cwebp', ['-quiet', '-q', '80', last.path, '-o', `${target}-still.webp`]);
  console.log('recorded', label, `${String(frames.length)} frames`);
}

/** Scrolls the nearest scrolling ancestor of `locator` so the element sits near its top. */
const bringUp = (locator) =>
  locator.evaluate((element) => element.scrollIntoView({ block: 'start', behavior: 'instant' }));

const SCENES = {
  // Plain writing: a new goal typed into the launch brief.
  note: async ({ page, shoot, openInSidebar, typeInto }) => {
    await openInSidebar('Launch brief');
    const goal = page.getByText('No open high-priority tasks on the day');
    await goal.waitFor();
    await shoot(1.8);
    await goal.click();
    // End stops at the first line break on a phone. Append after the entire goal.
    await goal.evaluate((element) => {
      const selection = document.getSelection();
      selection.selectAllChildren(element);
      selection.collapseToEnd();
    });
    await page.keyboard.press('Enter');
    const message = 'Send the launch email on Friday';
    await typeInto(page.locator('#main [contenteditable="true"]').first(), message, 5);
    await page.getByText(message, { exact: true }).waitFor();
    await shoot(2.4);
  },

  // Scroll through the example conversation in its chat note.
  pet: async ({ page, shoot, openInSidebar }) => {
    await openInSidebar('Plan launch week with Pip');
    const chat = page.locator('#main');
    for (const prompt of [
      'What is most likely to slip before launch?',
      'Lay out launch week as a table.',
      'Start the beta outreach now',
    ]) {
      await bringUp(chat.getByText(prompt).last());
      await shoot(3);
    }
  },

  // The budget artifact: change two amounts and the totals and chart follow.
  artifact: async ({ page, shoot, openInSidebar, typeInto }) => {
    await openInSidebar('Launch budget');
    await page.waitForSelector('text=Planned spend');
    await shoot(1.6);
    for (const [label, value] of [
      ['Launch video', '2500'],
      ['Events', '3200'],
    ]) {
      const field = page.getByLabel(label, { exact: true });
      // Typed over the selection: an emptied number field reads 0 and would keep it in front.
      await field.selectText();
      await typeInto(field, value, 2);
      await shoot(1.6);
    }
  },

  // The chart view of the launch tasks: bars, columns, a pie, then the items behind one bar.
  chart: async ({ page, phone, shoot, openInSidebar }) => {
    await openInSidebar('Product launch');
    await page.getByRole('button', { name: 'Full project' }).click();
    await (phone
      ? page.getByRole('combobox', { name: 'View', exact: true }).selectOption({ value: 'chart' })
      : page.getByRole('button', { name: 'chart', exact: true }).click());
    await page.getByLabel('Chart type', { exact: true }).first().waitFor();
    await shoot(1.6);
    for (const kind of ['Columns', 'Pie', 'Bars']) {
      const select = page.getByRole('combobox', { name: 'Chart type' });
      if (await select.isVisible()) await select.selectOption({ label: kind });
      else await page.locator('#main').getByRole('button', { name: kind, exact: true }).click();
      await shoot(1.5);
    }
    await page
      .locator('#main')
      .getByRole('button', { name: /In progress/ })
      .click();
    await shoot(2.4);
  },
  // The workspace graph: every note and the links between them, then one note picked out.
  graph: async ({ page, phone, shoot }) => {
    // Graph is an optional shortcut in the new Explorer.
    await page.getByRole('button', { name: 'Ada Demo' }).click();
    await page.getByRole('button', { name: 'Preferences', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Preferences' });
    await dialog.getByRole('button', { name: 'Sidebar', exact: true }).click();
    await dialog.getByRole('checkbox', { name: 'Graph' }).check();
    await dialog.getByRole('button', { name: 'Apply preferences' }).click();
    if (phone) await page.getByRole('button', { name: 'Show the Explorer' }).click();
    await page.getByRole('link', { name: 'Graph', exact: true }).click();
    // A phone opens on the list of connections; the recording is of the drawing.
    await page.getByRole('button', { name: 'Spatial graph' }).click();
    await page.waitForSelector('#main svg text');
    await page.waitForTimeout(1500);
    // Past the controls, so the drawing sits in the middle of the frame.
    const frame = async (seconds) => {
      await page.evaluate(() => {
        const drawings = [...document.querySelectorAll('#main svg')];
        const count = (svg) => svg.querySelectorAll('circle').length;
        drawings.sort((a, b) => count(b) - count(a));
        drawings[0].scrollIntoView({ block: 'center', behavior: 'instant' });
      });
      await shoot(seconds);
    };
    await frame(1.8);
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await frame(1.4);
    // A note's name and its links stand out while the pointer is on it; a phone has no pointer.
    for (const title of phone ? [] : ['Launch brief', 'Beta tester outreach']) {
      const at = await page.evaluate((name) => {
        const label = [...document.querySelectorAll('#main svg text')].find(
          (text) => text.textContent.trim() === name,
        );
        const box = label.parentElement.querySelector('circle').getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }, title);
      await page.mouse.move(at.x, at.y);
      await frame(2);
    }
    if (phone) {
      await page.getByRole('button', { name: 'Zoom in' }).click();
      await frame(2);
    }
  },
};

try {
  for (const [name, scene] of Object.entries(SCENES)) {
    if (only && !only.includes(name)) continue;
    for (const device of Object.keys(DEVICES))
      for (const scheme of ['light', 'dark']) await record(name, device, scheme, scene);
  }
} finally {
  await browser.close();
  server?.kill();
  await rm(scratch, { recursive: true, force: true });
}
