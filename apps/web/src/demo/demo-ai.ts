import type { HomeProject } from './home-project';
// The AI companion for the server-free demo: one pet, a conversation that already happened, and
// scripted replies. No model is involved, so the same message always gets the same answer.
import { petProviderSchema, petSettingsSchema } from '@nix/api-client';

type Json = Record<string, unknown>;

export interface DemoAiEnv {
  readonly friend?: HomeProject['friend'];
  readonly workspaceId: string;
  /** Ids of the sample items the seeded conversation talks about. */
  readonly ids: {
    readonly chat: string;
    readonly brief: string;
    readonly landing: string;
    readonly outreach: string;
  };
  readonly json: (value: unknown, status?: number) => Response;
}

type Route = [
  string,
  RegExp,
  (
    request: { readonly body: unknown; readonly query: URLSearchParams },
    match: RegExpMatchArray,
  ) => Response | null,
];

export const DEMO_PET_ID = '0199a000-0000-7000-8000-0000000000c1';
export const DEMO_PET_NAME = 'Pip';
export const DEMO_FOX = { id: '0199a000-0000-7000-8000-0000000000c3', name: 'Fox' };
export const DEMO_OCTO = { id: '0199a000-0000-7000-8000-0000000000c4', name: 'Octo' };
export const SCRIPTED_REPLY =
  'In this demo, my replies are scripted. Add a provider API key in Settings → AI on your own Nix to use companion chat and workspace tools.';

const demoModels = {
  anthropic: [
    { id: 'claude-haiku', name: 'Claude Haiku', default: true, supportsTools: true },
    { id: 'claude-sonnet', name: 'Claude Sonnet', default: false, supportsTools: true },
  ],
  openrouter: [
    { id: 'openai/gpt-4o', name: 'GPT-4o', default: true, supportsTools: true },
    {
      id: 'anthropic/claude-sonnet',
      name: 'Claude Sonnet',
      default: false,
      supportsTools: true,
    },
  ],
  openai: [
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', default: true, supportsTools: true },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', default: false, supportsTools: true },
  ],
};

const THINKING_MS = 600;
const SEEDED_AT = '2026-10-01T09:30:00+00:00';
const MEMORY_ID = '0199a000-0000-7000-8000-0000000000c2';
const MEMORY_TEXT = 'Prefers Friday launches';

export const demoPetSettings = (friend?: HomeProject['friend']): Json => ({
  enabled: true,
  activePetId: DEMO_PET_ID,
  profiles: [
    {
      id: DEMO_PET_ID,
      name: friend?.name ?? DEMO_PET_NAME,
      appearance: friend?.appearance ?? 'owl',
      instructions: '',
      applyWithoutAsking: false,
      provider: 'anthropic',
      model: '',
    },
    ...[
      { ...DEMO_FOX, appearance: 'fox' },
      { ...DEMO_OCTO, appearance: 'octopus' },
    ].map((pet) => ({
      ...pet,
      instructions: '',
      applyWithoutAsking: false,
      provider: 'anthropic',
      model: '',
    })),
  ],
  inlineWriting: false,
  memories: [{ id: MEMORY_ID, text: MEMORY_TEXT, createdAt: SEEDED_AT }],
  memoryMode: 'always',
});

/** The three exchanges, as the chat note stores them and as the pet panel shows them. */
function transcript(env: DemoAiEnv): { user: string; assistant: string }[] {
  const link = (id: string, title: string): string =>
    `[${title}](/w/${env.workspaceId}?item=${id})`;
  const program = [
    'root = Stack([title, facts, plan])',
    'title = Text("Launch week", "title")',
    'facts = Grid([open, high, done], 3)',
    'open = Stat("Open tasks", 6)',
    'high = Stat("High priority open", 3)',
    'done = Stat("Done", 2)',
    'plan = Table(["Day", "Focus", "Owner"], [["Mon", "Landing page and pricing", "Ada"], ["Tue", "Beta tester outreach", "Sam"], ["Wed", "Launch video edit", "Sam"], ["Thu", "Press kit and email", "Ada"], ["Fri", "Launch", "Everyone"]], "Launch week plan")',
  ].join('\n');
  return [
    {
      user: 'What is most likely to slip before launch?',
      assistant: [
        'I searched your workspace by meaning. Three notes matter most:',
        '',
        `- ${link(env.ids.brief, 'Launch brief')} sets the goals: 500 beta sign-ups and no open high-priority tasks on the day.`,
        `- ${link(env.ids.outreach, 'Beta tester outreach')} is high priority and has not started, and sign-ups depend on it.`,
        `- ${link(env.ids.landing, 'Landing page design')} was due yesterday, with the accessibility pass and final screenshots still open.`,
        '',
        'Start with the outreach.',
      ].join('\n'),
    },
    {
      user: 'Lay out launch week as a table.',
      assistant: `Here is launch week, built from your brief.\n\n\`\`\`openui-lang\n${program}\n\`\`\``,
    },
    {
      user: 'Start the beta outreach now, and remember that I prefer Friday launches.',
      assistant: [
        `Done. I set ${link(env.ids.outreach, 'Beta tester outreach')} to In progress after you approved it, and I'll remember you prefer Friday launches.`,
        '',
        `Next up is ${link(env.ids.landing, 'Landing page design')}: its final screenshots are the last blocker.`,
      ].join('\n'),
    },
  ];
}

const tool = (id: string, args: Json, result: string): Json => ({
  id,
  arguments: JSON.stringify({
    itemId: '',
    parentId: '',
    title: '',
    markdown: '',
    query: '',
    propertiesJson: '',
    specJson: '',
    ...args,
  }),
  status: 'completed',
  result,
  claimId: '',
});

export function createDemoAi(env: DemoAiEnv): { routes: Route[]; readSettings: () => Json } {
  const turns = transcript(env);
  let settings = demoPetSettings(env.friend);
  let settingsRevision = 1;

  // The chat note: text only, as Core stores it.
  const chatMessages: { id: string; role: string; text: string; seq: string }[] = [];
  const chatMessage = (role: string, text: string): void => {
    chatMessages.push({
      id: `0199a000-0000-7000-8000-${(0x500 + chatMessages.length).toString(16).padStart(12, '0')}`,
      role,
      text,
      seq: String(chatMessages.length + 1).padStart(6, '0'),
    });
  };
  for (const turn of turns) {
    chatMessage('user', turn.user);
    chatMessage('assistant', turn.assistant);
  }
  let chatRevision = 1;
  let chatTurn: Json | null = null;
  const conversation = (): Json => ({
    itemId: env.ids.chat,
    workspaceId: env.workspaceId,
    title: 'Plan launch week with Pip',
    sourceWorkspaceIds: [env.workspaceId],
    petId: DEMO_PET_ID,
    revision: chatRevision,
    canSend: true,
    canEdit: false,
    turn: chatTurn,
  });

  // The pet panel: the same exchange, and the last turn's tools already approved and applied.
  let panelMessages: { id: string; role: string; text: string }[] = turns.flatMap((turn, index) => [
    { id: `m${String(index + 1)}`, role: 'user', text: turn.user },
    { id: `m${String(index + 1)}:assistant`, role: 'assistant', text: turn.assistant },
  ]);
  let panelTools: Json[] = [
    tool(
      't1',
      { operation: 'search', query: 'what could slip before launch' },
      JSON.stringify({
        results: [
          { itemId: env.ids.brief, title: 'Launch brief' },
          { itemId: env.ids.outreach, title: 'Beta tester outreach' },
          { itemId: env.ids.landing, title: 'Landing page design' },
        ],
      }),
    ),
    tool(
      't2',
      {
        operation: 'set_properties',
        itemId: env.ids.outreach,
        propertiesJson: JSON.stringify({ status: 'In progress' }),
      },
      'Done.',
    ),
    tool(
      't3',
      { operation: 'remember', markdown: MEMORY_TEXT },
      JSON.stringify({ remembered: MEMORY_TEXT, alreadyKnown: false }),
    ),
  ];
  let panelRevision = 1;
  let panelState = 'idle';
  const connection = (): Json => ({
    provider: 'anthropic',
    status: 'connected',
    reason: '',
    canConnect: false,
    verificationUrl: '',
    userCode: '',
    state: panelState,
    messages: panelMessages,
    history: [],
    models: [{ id: 'claude-sonnet', name: 'Claude Sonnet', default: true, supportsTools: true }],
    tools: panelTools,
    revision: panelRevision,
    lockedRead: false,
    title: 'Plan launch week with Pip',
  });

  const field = (body: unknown, key: string): unknown =>
    typeof body === 'object' && body !== null ? (body as Json)[key] : undefined;
  const str = (body: unknown, key: string): string => {
    const value = field(body, key);
    return typeof value === 'string' ? value : '';
  };
  const reply = (apply: () => void): void => {
    setTimeout(apply, THINKING_MS);
  };

  const runtime = ({ body }: { readonly body: unknown }): Response => {
    const operation = field(body, 'operation');
    if (operation === 'send') {
      const text = str(body, 'text');
      const from = field(body, 'replaceFromMessageId');
      if (typeof from === 'string') {
        const at = panelMessages.findIndex((message) => message.id === from);
        if (at >= 0) panelMessages = panelMessages.slice(0, at);
      }
      const id = `u${String(panelRevision)}`;
      panelMessages = [...panelMessages, { id, role: 'user', text }];
      panelTools = [];
      panelState = 'thinking';
      panelRevision += 1;
      reply(() => {
        panelMessages = [
          ...panelMessages,
          { id: `${id}:assistant`, role: 'assistant', text: SCRIPTED_REPLY },
        ];
        panelState = 'success';
        panelRevision += 1;
      });
    } else if (operation === 'reset') {
      panelMessages = [];
      panelTools = [];
      panelState = 'idle';
      panelRevision += 1;
    }
    return env.json(connection());
  };
  const watch = (): Response => env.json(connection());
  const readSettings = () => ({ revision: settingsRevision, settings });

  const routes: Route[] = [
    ['GET', /^\/api\/v1\/me\/pets\/settings$/, () => env.json(readSettings())],
    [
      'PUT',
      /^\/api\/v1\/me\/pets\/settings$/,
      ({ body }) => {
        const next = petSettingsSchema.safeParse(field(body, 'settings'));
        if (!next.success)
          return env.json({ detail: 'Check your AI settings before saving.' }, 422);
        settings = { ...settings, ...next.data };
        settingsRevision += 1;
        return env.json(readSettings());
      },
    ],
    [
      'POST',
      /^\/api\/v1\/me\/pets\/providers\/(anthropic|openrouter|openai)\/models$/,
      ({ body }, match) => {
        const key = field(body, 'key');
        if (key !== null && key !== undefined)
          return env.json({ detail: 'The demo uses sample models without API keys.' }, 422);
        return env.json({ models: demoModels[petProviderSchema.parse(match[1])] });
      },
    ],
    [
      'GET',
      /^\/api\/v1\/me\/pets\/providers$/,
      () => env.json({ keys: [{ provider: 'anthropic', keyHint: 'demo', savedAt: SEEDED_AT }] }),
    ],
    // Jobs and plans need a server: "not found" hides their part of the panel, where the default
    // "not in the demo" answer would show a failed refresh.
    [
      'GET',
      /^\/api\/v1\/(items|workspaces)\/[^/]+\/pet-(runs|plans)$/,
      () => env.json({ detail: 'Jobs need a Nix server.' }, 404),
    ],
    ['POST', /^\/api\/v1\/me\/pets\/runtime(\/note)?$/, runtime],
    ['GET', /^\/api\/v1\/me\/pets\/runtime(\/note)?\/watch$/, watch],
    [
      'GET',
      /^\/api\/v1\/conversations\/([^/]+)$/,
      (_, [, id]) => (id === env.ids.chat ? env.json(conversation()) : null),
    ],
    [
      'GET',
      /^\/api\/v1\/conversations\/([^/]+)\/watch$/,
      (_, [, id]) => (id === env.ids.chat ? env.json(conversation()) : null),
    ],
    [
      'GET',
      /^\/api\/v1\/conversations\/([^/]+)\/messages$/,
      ({ query }, [, id]) => {
        if (id !== env.ids.chat) return null;
        const after = query.get('cursor') ?? '';
        return env.json({
          items: chatMessages
            .filter((message) => message.seq > after)
            .map((message) => ({ ...message, createdAt: SEEDED_AT, authorId: null })),
          nextCursor: null,
        });
      },
    ],
    [
      'POST',
      /^\/api\/v1\/conversations\/([^/]+)\/turns$/,
      ({ body }, [, id]) => {
        if (id !== env.ids.chat) return null;
        const requestId = str(body, 'requestId');
        chatMessage('user', str(body, 'text'));
        chatTurn = {
          id: '0199a000-0000-7000-8000-0000000000d1',
          requestId,
          status: 'running',
          error: null,
          text: '',
        };
        chatRevision += 1;
        reply(() => {
          chatMessage('assistant', SCRIPTED_REPLY);
          chatTurn = { ...chatTurn, status: 'completed' };
          chatRevision += 1;
        });
        return env.json(conversation());
      },
    ],
    [
      'POST',
      /^\/api\/v1\/conversations\/([^/]+)\/cancel$/,
      (_, [, id]) => (id === env.ids.chat ? env.json(conversation()) : null),
    ],
  ];
  return { routes, readSettings };
}
