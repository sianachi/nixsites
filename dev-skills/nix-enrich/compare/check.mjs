// Opens every before.html and after.html headless, reports script errors and horizontal overflow
// at phone, tablet and desktop widths, and saves a desktop screenshot of each.
// Run from the repo: node dev-skills/nix-enrich/compare/check.mjs [view ...]
// The workspace is .local/enrich in the repo, or NIX_ENRICH_DIR.
import { createRequire } from 'node:module';
import { readdirSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const here = process.env.NIX_ENRICH_DIR ?? resolve(repo, '.local/enrich');
const require = createRequire(resolve(repo, 'apps/web/package.json'));
const { chromium } = require('playwright');
const only = process.argv.slice(2);
const views = readdirSync(resolve(here, 'views')).filter((v) =>
  only.length ? only.includes(v) : true,
);
mkdirSync(resolve(here, 'shots'), { recursive: true });
const browser = await chromium.launch();
for (const view of views) {
  for (const which of ['before', 'after']) {
    const file = resolve(here, 'views', view, `${which}.html`);
    if (!existsSync(file)) {
      console.log(`${view}/${which}: MISSING`);
      continue;
    }
    const notes = [];
    for (const [name, width] of [
      ['phone', 390],
      ['tablet', 820],
      ['desktop', 1280],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 760 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message.slice(0, 140)));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text().slice(0, 140));
      });
      await page.goto('file://' + file);
      await page.waitForTimeout(250);
      const info = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        text: document.body.innerText.trim().length,
        enrich: document.querySelectorAll('[data-enrich]').length,
      }));
      if (errors.length) notes.push(`${name} errors: ${[...new Set(errors)].join(' | ')}`);
      if (info.overflow > 2) notes.push(`${name} overflows by ${info.overflow}px`);
      if (info.text < 40) notes.push(`${name} looks empty`);
      if (name === 'desktop') {
        notes.push(`data-enrich: ${info.enrich}`);
        await page.screenshot({ path: resolve(here, 'shots', `${view}-${which}.png`) });
      }
      await page.close();
    }
    console.log(`${view}/${which}: ${notes.join('; ')}`);
  }
}
await browser.close();
