import type { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as PetsModule from './commands/pets.ts';

const petCommand = vi.fn<typeof PetsModule.petCommand>(() => Promise.resolve());

// commander only copies a command's `_exitCallback` onto a subcommand at the moment the
// subcommand is created (`Command.copyInheritedSettings`); `buildProgram()` has already built
// the whole `pet` subtree by the time it returns, so `program.exitOverride()` alone never reaches
// `pet`'s own option parser. Apply it to every command in the tree instead, so an invalid
// `--after` throws a CommanderError here rather than calling the real `process.exit`.
function overrideExitRecursively(command: Command): void {
  command.exitOverride();
  for (const sub of command.commands) {
    overrideExitRecursively(sub);
  }
}

vi.mock('./commands/pets.ts', async () => {
  const actual = await vi.importActual<typeof PetsModule>('./commands/pets.ts');
  return {
    ...actual,
    petCommand: (...args: Parameters<typeof actual.petCommand>) => petCommand(...args),
  };
});

// buildProgram() is imported after the mock above is registered, so `pet <operation>`'s action
// calls the stub instead of driving a real session and network request.
const { buildProgram } = await import('./index.ts');
const { buildDevProgram } = await import('./dev.ts');

describe('dev-only commands', () => {
  const petCommands = (program: Command) =>
    program.commands.find((c) => c.name() === 'pet')?.commands.map((c) => c.name());

  it('keeps pet eval out of nixctl and in the dev entry point', () => {
    expect(petCommands(buildProgram())).not.toContain('eval');
    expect(petCommands(buildDevProgram())).toContain('eval');
  });
});

describe('workspace query command', () => {
  it('rejects the retired item and view arguments before opening a session', async () => {
    const program = buildProgram();
    overrideExitRecursively(program);
    await expect(
      program.parseAsync(['query', 'item', '--view', 'old', '--today', '2026-10-01'], {
        from: 'user',
      }),
    ).rejects.toThrow(/--workspace|--view/);
  });
});

describe('MCP desktop links', () => {
  it('uses the configured public URL on stdio and lets the explicit option override it', async () => {
    const server = await import('./mcp.ts');
    const spy = vi.spyOn(server, 'runWorkspaceMcpServer').mockResolvedValue();
    vi.stubEnv('NIX_MCP_LISTEN', undefined);
    vi.stubEnv('NIX_MCP_PUBLIC_URL', 'https://nix.example/mcp');
    try {
      const args = ['--profile', 'home', 'mcp'];
      await buildProgram().parseAsync(args, { from: 'user' });
      expect(spy).toHaveBeenCalledWith('home', 'https://nix.example/mcp');
      await buildProgram().parseAsync([...args, '--public-url', 'https://other.example/mcp'], {
        from: 'user',
      });
      expect(spy).toHaveBeenLastCalledWith('home', 'https://other.example/mcp');
    } finally {
      vi.unstubAllEnvs();
      spy.mockRestore();
    }
  });
});

describe('public health command', () => {
  it('passes an explicit Core origin to the anonymous health probe', async () => {
    const healthModule = await import('./commands/health.ts');
    const spy = vi.spyOn(healthModule, 'readHealth').mockResolvedValue();
    try {
      const program = buildProgram();
      overrideExitRecursively(program);
      await program.parseAsync(['--json', 'health', '--api-url', 'http://localhost:5014'], {
        from: 'user',
      });
      expect(spy).toHaveBeenCalledWith(
        'http://localhost:5014',
        expect.objectContaining({ json: true }),
        undefined,
        { checkSession: false, checkWeb: false },
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('opts into the anonymous browser-session check only when requested', async () => {
    const healthModule = await import('./commands/health.ts');
    const spy = vi.spyOn(healthModule, 'readHealth').mockResolvedValue();
    try {
      const program = buildProgram();
      overrideExitRecursively(program);
      await program.parseAsync(
        ['--json', 'health', '--api-url', 'http://localhost:5014', '--check-session'],
        { from: 'user' },
      );
      expect(spy).toHaveBeenCalledWith(
        'http://localhost:5014',
        expect.objectContaining({ json: true }),
        undefined,
        { checkSession: true, checkWeb: false },
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('requires an explicit origin before making a request', async () => {
    const program = buildProgram();
    overrideExitRecursively(program);
    await expect(program.parseAsync(['health'], { from: 'user' })).rejects.toThrow(/--api-url/);
  });
});

describe('pet --after validation', () => {
  afterEach(() => {
    petCommand.mockClear();
  });

  it('accepts a non-negative integer and passes it through to petCommand', async () => {
    const program = buildProgram();
    overrideExitRecursively(program);

    await program.parseAsync(
      ['pet', 'watch', '--workspace', 'w1', '--pet', 'p1', '--after', '42'],
      { from: 'user' },
    );

    expect(petCommand).toHaveBeenCalledTimes(1);
    const options = petCommand.mock.calls[0]?.[2];
    expect(options?.after).toBe(42);
  });

  it.each([
    ['a negative', '-1'],
    ['a non-integer', '1.5'],
  ])('rejects %s --after before petCommand ever runs', async (_case, after) => {
    const program = buildProgram();
    overrideExitRecursively(program);

    await expect(
      program.parseAsync(['pet', 'watch', '--workspace', 'w1', '--pet', 'p1', '--after', after], {
        from: 'user',
      }),
    ).rejects.toThrow(/non-negative integer/);
    expect(petCommand).not.toHaveBeenCalled();
  });
});

describe('pet --max-tool-calls', () => {
  afterEach(() => {
    petCommand.mockClear();
  });

  it('passes the parsed numeric limit to a send', async () => {
    const program = buildProgram();
    await program.parseAsync(['pet', 'send', '--max-tool-calls', '20'], { from: 'user' });
    expect(petCommand.mock.calls[0]?.[2].maxToolCalls).toBe(20);
  });

  it('rejects the limit on eval, which uses each case’s own limit', async () => {
    const program = buildDevProgram();
    await expect(
      program.parseAsync(['pet', 'eval', '--suite', 'workflows', '--max-tool-calls', '1'], {
        from: 'user',
      }),
    ).rejects.toThrow('--max-tool-calls is only available with pet send.');
  });
});

describe('auth login flag collection', () => {
  it('defaults to browser login and accepts a manual approval URL', async () => {
    const authModule = await import('./commands/auth.ts');
    const spy = vi.spyOn(authModule, 'login').mockImplementation(() => Promise.resolve());
    try {
      const program = buildProgram();
      overrideExitRecursively(program);
      await program.parseAsync(
        ['auth', 'login', '--api-url', 'http://localhost:5173', '--no-browser'],
        { from: 'user' },
      );
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          apiUrl: 'http://localhost:5173',
          browser: false,
          token: undefined,
        }),
        expect.anything(),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('automations create flag collection', () => {
  it('collects repeatable flags and leaves unused ones absent', async () => {
    const automationsModule = await import('./commands/automations.ts');
    const spy = vi
      .spyOn(automationsModule, 'createAutomation')
      .mockImplementation(() => Promise.resolve());
    try {
      const program = buildProgram();
      overrideExitRecursively(program);
      await program.parseAsync(
        [
          'automations',
          'create',
          '--workspace',
          'w1',
          '--name',
          'n',
          '--when-changed',
          'status',
          '--if',
          'a=1',
          '--if',
          'b!=2',
          '--set',
          'c=3',
        ],
        { from: 'user' },
      );
      const options = spy.mock.calls[0]?.[1];
      expect(options?.if).toEqual(['a=1', 'b!=2']);
      expect(options?.set).toEqual(['c=3']);
      expect(options?.createProp).toBeUndefined();
      expect(options?.ifEmpty).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('search --limit', () => {
  it.each(['abc', '0', '-3'])('rejects --limit %s before any request', async (limit) => {
    const program = buildProgram();
    overrideExitRecursively(program);

    await expect(
      program.parseAsync(['search', 'x', '--limit', limit], { from: 'user' }),
    ).rejects.toThrow(/--limit must be a positive integer\./);
  });
});

describe('command help examples', () => {
  it('shows an Examples block on export --help', () => {
    const exportCommand = buildProgram().commands.find((c) => c.name() === 'export');
    expect(exportCommand?.helpInformation()).not.toContain('Examples:');
    let text = '';
    exportCommand?.configureOutput({ writeOut: (str) => (text += str) });
    exportCommand?.outputHelp();
    expect(text).toContain('Examples:');
  });
});
