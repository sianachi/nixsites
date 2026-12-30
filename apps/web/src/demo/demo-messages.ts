import { demoThread, type DemoItem } from './demo-navigation';
// The demo's group chat: a message thread the person started with three pets, and scripted replies
// when a visitor writes in it. Items are what the real message view reads: type `message`, with
// the text, author and addressees in the server-owned `$message` property.
import { DEMO_FOX, DEMO_OCTO, DEMO_PET_ID, DEMO_PET_NAME } from './demo-ai';

type Json = Record<string, unknown>;

const PIP = { id: DEMO_PET_ID, name: DEMO_PET_NAME };
const PETS = [DEMO_FOX, DEMO_OCTO, PIP];

const THINKING_MS = 600;
const MESSAGE_SCRIPTED_REPLY =
  'In this demo, our replies are scripted. Add a provider API key in Settings → AI on your own Nix to chat with your companions.';

export interface DemoMessagesEnv {
  readonly items: () => readonly DemoItem[];
  readonly toItem: (item: DemoItem) => Json;
  readonly principal: { readonly id: string; readonly name: string };
  readonly json: (value: unknown, status?: number) => Response;
  /** Adds a message item under `parentId`; null when that is not a message in the demo. */
  readonly add: (parentId: string, properties: Json) => Json | null;
}

const pet = (entry: { id: string; name: string }) => ({ ...entry, kind: 'pet' as const });
const messageProperties = (
  author: Json,
  to: readonly { id: string; name: string }[],
  text: string,
): Json => ({
  $message: JSON.stringify({ text, author, to: to.map(pet) }),
});

interface DemoThreadItem {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly title: string;
  readonly seq: number;
  readonly properties: Json;
  readonly updatedAt: string;
  readonly createdAt: string;
}

/** The seeded "Hosting decision" thread, oldest first; each reply sits under the one before. */
export function seedThread(
  person: { readonly id: string; readonly name: string },
  nextId: () => string,
  seq: number,
): DemoThreadItem[] {
  const now = Date.now();
  const rows: [Json, readonly { id: string; name: string }[], string][] = [
    [
      { ...person, kind: 'person' },
      PETS,
      'Managed, or our own server? Please talk it through and tell me what you would pick.',
    ],
    [pet(DEMO_FOX), [], 'Managed. Backups are handled.'],
    [pet(DEMO_OCTO), [DEMO_FOX], 'Our own server costs a third.'],
    [pet(PIP), [], 'Summary: go managed, review at 50 seats.'],
  ];
  let parentId: string | null = null;
  return rows.map(([author, to, text], index) => {
    const id = nextId();
    const entry = {
      id,
      parentId,
      type: 'message',
      title: index === 0 ? 'Hosting decision' : text,
      seq: index === 0 ? seq : 1,
      properties: messageProperties(author, to, text),
      updatedAt: new Date(now - (rows.length - index) * 60_000).toISOString(),
      createdAt: new Date(now - (rows.length - index) * 60_000).toISOString(),
    };
    parentId = id;
    return entry;
  });
}

type Route = [
  string,
  RegExp,
  (request: { readonly body: unknown }, match: RegExpMatchArray) => Response | null,
];

export function createDemoMessages(env: DemoMessagesEnv): Route[] {
  // Pet turns still running, by message id.
  const working = new Map<string, { petId: string; name: string }[]>();
  const turnsFor = (id: string) =>
    (working.get(id) ?? []).map((turn) => ({
      ...turn,
      status: 'working',
      reason: null,
      expiresAt: null,
    }));
  return [
    [
      'GET',
      /^\/api\/v1\/items\/([^/]+)\/thread$/,
      (_, [, id]) => {
        const result = demoThread(env.items(), id ?? '', env.toItem, turnsFor);
        return result ? env.json(result) : null;
      },
    ],
    [
      'POST',
      /^\/api\/v1\/items\/([^/]+)\/messages$/,
      ({ body }, [, parentId]) => {
        const record = typeof body === 'object' && body !== null ? (body as Json) : {};
        const text = typeof record.text === 'string' ? record.text : '';
        const to = (Array.isArray(record.to) ? (record.to as { id: string }[]) : []).flatMap(
          ({ id }) => PETS.filter((entry) => entry.id === id),
        );
        const posted = parentId
          ? env.add(parentId, messageProperties({ ...env.principal, kind: 'person' }, to, text))
          : null;
        if (posted === null) return null;
        const messageId = String(posted.id);
        const turns = to.map((entry) => ({ petId: entry.id, name: entry.name }));
        if (turns.length > 0) working.set(messageId, turns);
        turns.forEach((entry, index) => {
          setTimeout(
            () => {
              env.add(
                messageId,
                messageProperties(
                  pet({ id: entry.petId, name: entry.name }),
                  [],
                  MESSAGE_SCRIPTED_REPLY,
                ),
              );
              const rest = (working.get(messageId) ?? []).filter(
                (turn) => turn.petId !== entry.petId,
              );
              if (rest.length > 0) working.set(messageId, rest);
              else working.delete(messageId);
            },
            THINKING_MS * (index + 1),
          );
        });
        return env.json(
          {
            message: posted,
            pets: turnsFor(messageId),
            budget: null,
          },
          201,
        );
      },
    ],
    [
      'GET',
      /^\/api\/v1\/items\/([^/]+)\/pet-turns$/,
      (_, [, messageId]) =>
        env.json({
          pets: turnsFor(messageId ?? ''),
        }),
    ],
  ];
}
