import fs from 'node:fs';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { getContext } from './journey.mjs';

export async function rapid(browser, target, fixture) {
  const { ctx, page, network, trouble } = await getContext(browser, target);
  const wait = async (marker) => {
    const body = page.locator('main [aria-label="Note body"]');
    await body
      .getByText(marker + ' begins here.', { exact: true })
      .first()
      .waitFor({ timeout: 10000 });
    await body
      .getByText('End of ' + marker + '.', { exact: true })
      .first()
      .waitFor({ timeout: 5000 });
    await page
      .locator('[aria-label="Status bar"]')
      .getByText('Synced', { exact: true })
      .waitFor({ timeout: 7000 });
  };
  const click = (name) =>
    page
      .locator('ul[aria-label="Items"]')
      .getByText('Atlas ' + name, { exact: true })
      .first()
      .click({ timeout: 5000 });
  const tally = (from) =>
    [...network.values()]
      .slice(from)
      .map(({ path, status, aborted }) => ({ path, status, aborted }));
  try {
    const { Atlas: A } = fixture;
    await page.goto(target.origin + '/w/' + A.ws + '?item=' + A.Landing);
    await wait('Atlas overview');
    await pause(400);
    const start = network.size;
    await click('Brief');
    await click('Journal');
    await click('Brief');
    await wait('Atlas planning');
    await pause(900);
    assert.equal(new URL(page.url()).searchParams.get('item'), A.Brief);
    assert.equal(await page.getByText('End of Atlas journal.', { exact: true }).count(), 0);
    await wait('Atlas planning');
    const changes = tally(start);
    const follow = network.size;
    await page
      .getByRole('button', { name: 'Item settings', exact: true })
      .first()
      .click({ timeout: 5000 });
    await page
      .getByRole('button', { name: 'Backlinks', exact: true })
      .first()
      .click({ timeout: 5000 });
    await page
      .getByText(/nothing links here yet/i)
      .first()
      .waitFor({ timeout: 5000 });
    await pause(350);
    const panel = tally(follow);
    if (!target.baseline) {
      assert.equal(changes.filter((row) => row.path.endsWith('/backlinks')).length, 0);
      assert.equal(panel.filter((row) => row.path.endsWith('/backlinks')).length, 1);
    }
    assert.deepEqual(trouble.errors, []);
    assert.deepEqual(trouble.http, []);
    assert.deepEqual(trouble.external, []);
    fs.writeFileSync(target.key + '-rapid.json', JSON.stringify({ changes, panel }, null, 2));
    console.log(
      target.key,
      'rapid navigation',
      changes.length,
      'starts',
      changes.filter((r) => r.aborted).length,
      'cancellations, follow-up',
      panel.length,
    );
  } finally {
    await ctx.close();
  }
}
