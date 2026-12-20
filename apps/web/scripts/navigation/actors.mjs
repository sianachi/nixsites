import { setTimeout as pause } from 'node:timers/promises';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { callOperation } from '@nix/api-client';
import { cliSession } from './pressure.mjs';

// Browser-only long polls have per-principal limits. Use individual test
// accounts and real invitations in a separate, disposable clone.
export const address = (index) =>
  index === 0 ? 'dev@nix.localhost' : 'nav-actor-' + index + '@nix.localhost';
export async function actors(browser, login, fixture) {
  const admin = await login(browser, 'actors');
  assert.equal(admin.db, 'nav_actors');
  assert.ok(!fs.existsSync('actors.ready'));
  const { client } = await cliSession(admin);
  const workspaceId = fixture.Atlas.ws;
  const call = (name, path = {}, body) =>
    callOperation(client, name, { path, body }, AbortSignal.timeout(20000));
  const people = (await call('ListPeople')).people;
  const members = (await call('ListWorkspaceMembers', { workspaceId })).items;
  const invitations = (await call('ListWorkspaceInvitations', { workspaceId })).items;
  let remaining = 9;
  for (let index = 1; index < 20; index++) {
    const email = address(index);
    const known = people.find((row) => row.email === email);
    if (known?.hasPassword && members.some((row) => row.subjectId === known.id)) continue;
    // Account lookup, setup and sign-in share one bounded login window.
    if (remaining === 0) {
      await pause(61000);
      remaining = 9;
    }
    remaining--;
    const added = known
      ? null
      : await call('AddPerson', {}, { name: 'Synthetic reader ' + index, email });
    const person = known ?? added.person;
    assert.equal(person.email, email);
    assert.equal(person.isAdmin, false);
    if (!person.hasPassword) {
      const link =
        added?.link ??
        (await call(
          'IssuePersonResetLink',
          { id: person.id },
          { currentPassword: 'nix-dev-password' },
        ));
      const url = new URL(link.url);
      assert.ok(url.origin === admin.origin);
      const ctx = await browser.newContext(admin.options);
      try {
        const page = await ctx.newPage();
        await page.goto(url.href);
        await page.locator('input[type=password]').fill('nix-dev-password');
        const ready = page.waitForResponse(
          async (response) =>
            new URL(response.url()).pathname === '/auth/session' &&
            response.ok() &&
            (await response.json().catch(() => null))?.authenticated,
        );
        await page.getByRole('button', { name: 'Set password and sign in', exact: true }).click();
        await ready;
      } catch {
        throw new Error('Synthetic account setup failed at ' + index);
      } finally {
        await ctx.close();
      }
    }
    const reader = await login(browser, 'actors', index);
    const user = (await cliSession(reader)).client;
    if (!members.some((row) => row.subjectId === person.id)) {
      const invite =
        invitations.find(
          (row) => row.targetPrincipalId === person.id && row.status === 'pending',
        ) ??
        (await call(
          'CreateWorkspaceInvitation',
          { workspaceId },
          { principalId: person.id, role: 'editor' },
        ));
      await callOperation(user, 'AcceptWorkspaceInvitation', {
        path: { workspaceId, invitationId: invite.id },
      });
    }
    const note = await callOperation(user, 'GetItem', { path: { itemId: fixture.Atlas.Brief } });
    assert.equal(note.id, fixture.Atlas.Brief);
    console.log('Verified local account and workspace grant', index + 1);
  }
  fs.writeFileSync('actors.ready', '20\n');
}
