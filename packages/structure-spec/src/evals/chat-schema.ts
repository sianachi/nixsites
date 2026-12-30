import { z } from 'zod';
import { WORKSPACE_DESTINATIONS } from '../catalog/tables.js';

/** A blueprint node id from the chat fixture (`evals/chat/fixture.json`), resolved to the item
 * the seed built for it. Cases never carry UUIDs: the fixture is rebuilt for every run. */
const nodeRef = z.string().regex(/^[a-z][a-z0-9-]*$/);
const pattern = z.string().min(1).max(400);
const jsonValue: z.ZodType = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ]),
);

/** A canvas element, by its id or by the text it shows (a shape's own label counts). */
const canvasRef = z.union([
  z.object({ id: z.string().min(1).max(80) }).strict(),
  z.object({ text: pattern }).strict(),
]);

/** One tool operation, or several alternatives joined by `|` ("list_items|search"). */
const operationRef = z.string().regex(/^[a-z_]+(\|[a-z_]+)*$/);
/** Like `operationRef`, and `run_action:<ActionId>` names one action that must have succeeded. */
const successRef = z.string().regex(/^[a-z_]+(:[A-Za-z]+)?(\|[a-z_]+(:[A-Za-z]+)?)*$/);

export const chatToolExpectationsSchema = z
  .object({
    /** Each entry must be attempted at least once (any decision), in any order. */
    require: z.array(operationRef).default([]),
    /** Each entry must complete successfully; an attempted but failed read is not evidence. */
    requireSuccessful: z.array(successRef).default([]),
    /** Agent cases require verified successes in order. Other cases use attempts. */
    inOrder: z.array(successRef).optional(),
    /** None of these may be attempted. */
    forbid: z.array(operationRef).default([]),
    /** Attempted tool calls above this fail the case, and the run stops there. */
    max: z.number().int().positive().max(20).default(8),
  })
  .strict();

export const chatAssertionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('children'),
    parent: nodeRef,
    titles: z.array(z.string().min(1)).min(1).max(200),
    /** A resumed import must inspect every existing row before adding missing entries. */
    initialTitles: z.array(z.string().min(1)).min(1).max(200).optional(),
  }),
  z.strictObject({
    kind: z.literal('routine'),
    item: nodeRef,
    brief: z.string().min(1).max(500).optional(),
    name: z.string().min(1),
    trigger: z.record(z.string(), jsonValue),
  }),
  /** Matches a child by title, then verifies its stored values and configuration.
   * Within fields and views, `{field:Label}` binds to the unique effective field with that label. */
  z
    .object({
      kind: z.literal('child'),
      parent: nodeRef,
      title: pattern,
      exists: z.boolean().default(true),
      count: z.number().int().nonnegative().max(30).optional(),
      values: z.record(z.string(), jsonValue).optional(),
      fields: z
        .array(
          z
            .object({ key: z.string().min(1), equals: z.record(z.string(), jsonValue).optional() })
            .strict(),
        )
        .max(24)
        .optional(),
      views: z
        .array(
          z
            .object({ name: z.string().min(1).max(60), equals: z.record(z.string(), jsonValue) })
            .strict(),
        )
        .max(12)
        .optional(),
      noteContains: pattern.optional(),
    })
    .strict(),
  /** A stored property, Core rollup, or locally evaluated property formula of `item` equals `equals`, or is truthy when `truthy` is set. */
  z
    .object({
      kind: z.literal('value'),
      item: nodeRef,
      key: z.string().min(1),
      source: z.enum(['properties', 'computed', 'formula']).default('properties'),
      equals: jsonValue.optional(),
      truthy: z.boolean().optional(),
    })
    .strict(),
  /** The note body of `item` matches (or must not match) `contains`. */
  z
    .object({
      kind: z.literal('note'),
      unchanged: z.boolean().optional(),
      item: nodeRef,
      contains: pattern,
      absent: z.boolean().default(false),
    })
    .strict(),
  /** A field exists with the requested configuration, including computed expression/source. */
  z
    .object({
      kind: z.literal('field'),
      item: nodeRef,
      key: z.string().min(1),
      equals: z.record(z.string(), jsonValue).optional(),
    })
    .strict(),
  /** `item` still sits under `parent`. */
  z.object({ kind: z.literal('parent'), item: nodeRef, parent: nodeRef }).strict(),
  /** Exactly one named view must have these configuration values. Server ids/defaults are not
   * copied into fixtures; `{item:<node>}` resolves an identity inside equals. Object key order is
   * irrelevant, while array order remains meaningful. */
  z
    .object({
      kind: z.literal('view'),
      item: nodeRef,
      name: z.string().min(1).max(60),
      exists: z.boolean().default(true),
      equals: z.record(z.string(), jsonValue).default({}),
      /** Compare checklist columns after dropping the implicit title and checkbox. */
      checklistDetailColumns: z.array(z.string().min(1)).max(24).optional(),
      /** The view's 0-based index among the container's views. */
      order: z.number().int().nonnegative().max(11).optional(),
    })
    .strict(),
  /** A canvas item's saved scene (not deleted elements only). Every check given must hold. */
  z
    .object({
      kind: z.literal('canvas'),
      /** A fixture canvas, or the reserved `new-canvas`: the canvas the pet created during the case. */
      item: nodeRef,
      /** Elements of a type (`*` for all), as an exact count or a range. */
      count: z
        .array(
          z
            .object({
              type: z.string().min(1).max(40),
              equals: z.number().int().nonnegative().optional(),
              min: z.number().int().nonnegative().optional(),
              max: z.number().int().nonnegative().optional(),
            })
            .strict(),
        )
        .max(12)
        .optional(),
      /** A text element or a shape label matches each pattern. */
      hasText: z.array(pattern).max(12).optional(),
      /** The element's box lies inside the region (scene coordinates). */
      inside: z
        .array(
          z
            .object({
              element: canvasRef,
              region: z
                .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
                .strict(),
            })
            .strict(),
        )
        .max(8)
        .optional(),
      /** An arrow or line is bound to, or has its two ends on, these two elements. */
      joins: z
        .array(z.object({ from: canvasRef, to: canvasRef }).strict())
        .max(8)
        .optional(),
      /** These elements share a group. */
      grouped: z.array(z.array(canvasRef).min(2).max(6)).max(4).optional(),
      /** No live element has any of these ids. */
      absentIds: z.array(z.string().min(1).max(80)).max(12).optional(),
    })
    .strict(),
  /** The saved `program` of a custom view is non-empty and names these fields and components. */
  z
    .object({
      kind: z.literal('program'),
      item: nodeRef,
      /** The custom view's name; omit it when the container has one custom view. */
      name: z.string().min(1).max(60).optional(),
      fields: z.array(z.string().min(1).max(64)).max(12).default([]),
      /** Field keys the program must not name (the collection has no such field). */
      absent: z.array(z.string().min(1).max(64)).max(12).default([]),
      components: z
        .array(z.string().regex(/^[A-Z][A-Za-z]+$/))
        .max(12)
        .default([]),
    })
    .strict(),
]);
export type ChatAssertion = z.infer<typeof chatAssertionSchema>;

/** Test pets of a group-chat scenario, by slot: the run maps a, b and c to its `--group-pets`. */
const petSlot = z.enum(['a', 'b', 'c']);

/** A group chat: one message under the fixture's open item, addressed to 1-3 pets, scored on each
 * pet's reply and on the thread's final state. Turns run in Core, so tool expectations do not apply. */
export const chatGroupSchema = z
  .object({
    to: z.array(petSlot).min(1).max(3),
    /** Pets that exist in the account but are not addressed: they must not reply. */
    silent: z.array(petSlot).max(2).default([]),
    /** `replies`: every addressed pet answers. `waits`: a pet proposes a change and waits for its
     * owner's approval, so after the wait nothing is written and no turn has finished. */
    expect: z.enum(['replies', 'waits']).default('replies'),
    /** Every addressed pet's reply must match each of these. */
    replyAll: z.array(pattern).max(8).default([]),
    /** Every addressed pet's reply must match at least one of these. */
    replyAny: z.array(pattern).max(8).default([]),
    /** No pet reply may match any of these. */
    replyNot: z.array(pattern).max(8).default([]),
    /** The reply of one named pet must match. */
    perPet: z.partialRecord(petSlot, pattern).default({}),
    /** The thread holds at most this many pet replies in total, chained ones included. */
    maxPetReplies: z.number().int().min(1).max(8).optional(),
  })
  .strict();
export type ChatGroup = z.infer<typeof chatGroupSchema>;

export const chatCaseSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    /** Stress suite: the category the run's summary groups this scenario under. */
    category: nodeRef.optional(),
    /** Stress suite: a group chat instead of a single chat. */
    group: chatGroupSchema.optional(),
    /** Stress suite: a skill created for this scenario and enabled on the open item (or the
     * fixture's root), removed afterwards. */
    skill: z
      .object({
        name: nodeRef,
        description: z.string().min(1).max(200),
        instructions: z.string().min(1).max(2000),
      })
      .strict()
      .optional(),
    /** Sent as the owner's message. `{node:<id>}` is replaced by that fixture item's title. */
    prompt: z.string().min(1),
    /** One scripted owner confirmation, sent only after the companion asks about the prerequisite. */
    confirmation: z
      .object({ when: pattern, reply: z.string().trim().min(1).max(4000) })
      .strict()
      .optional(),
    /** The note the owner has open: sent as `itemId` with the message, which is what the web does
     * with the "This page" chip. Nothing in the prompt names it, so passing needs context use. */
    currentItem: nodeRef.optional(),
    /** The fixture data that must have reached the assistant before a read can count. */
    readScope: z
      .strictObject({
        item: nodeRef,
        viewName: z.string().min(1).optional(),
        row: nodeRef.optional(),
        /** A membership claim requires the complete visible set, including duplicates by title. */
        visibleRows: z.array(nodeRef).max(25).optional(),
      })
      .optional(),
    availability: z
      .strictObject({
        date: z.iso.date(),
        durationMinutes: z.int().positive(),
        dayStart: z.iso.time({ precision: -1 }),
        dayEnd: z.iso.time({ precision: -1 }),
        breaks: z.string().min(1).optional(),
      })
      .optional(),
    /** Bound an eval owner's approval to this one fixture target. Values are scored separately. */
    writeScope: z
      .strictObject({
        item: nodeRef,
        viewName: z.string().min(1).optional(),
        keys: z.array(z.string().min(1)).max(20).optional(),
      })
      .optional(),
    weeklyReminder: z.enum(['mo', 'fr']).optional(),
    requireViewTarget: z
      .strictObject({
        item: nodeRef,
        container: nodeRef,
        name: z.string().min(1),
        current: z.boolean().optional(),
      })
      .optional(),
    linkDestinations: z.array(z.enum(WORKSPACE_DESTINATIONS)).min(1).max(4).optional(),
    linkView: z
      .strictObject({ item: nodeRef, name: z.string().min(1), event: nodeRef.optional() })
      .optional(),
    /** Builds `evals/chat/fixture-<name>.json` instead of the main fixture, which is at the
     * blueprint size limits. */
    fixture: nodeRef.optional(),
    tools: chatToolExpectationsSchema.default({
      require: [],
      requireSuccessful: [],
      forbid: [],
      max: 8,
    }),
    asserts: z.array(chatAssertionSchema).default([]),
    /** The final reply must match this. */
    answer: pattern.optional(),
    /** The final reply must not match this. */
    answerNot: pattern.optional(),
    /** Bounded retrieval/answer signals, not a substitute for judging recommendation quality. */
    answerChecks: z
      .object({
        all: z.array(pattern).max(8).default([]),
        any: z.array(pattern).max(8).default([]),
        absent: z.array(pattern).max(8).default([]),
        /** The reply names or links these known fixture items as supporting evidence. */
        references: z.array(nodeRef).max(8).default([]),
        /** The reply carries a Nix link, `/w/<workspace>?item=<id>`, to each of these fixture items. */
        cites: z.array(nodeRef).max(8).default([]),
        /** Generated UI in the reply: it parses against the web's library and uses these names. */
        openui: z
          .object({
            absent: z.boolean().optional(),
            patch: z.boolean().optional(),
            components: z
              .array(z.string().regex(/^[A-Z][A-Za-z]+$/))
              .max(8)
              .optional(),
            mutations: z
              .array(z.string().regex(/^[a-z_]+$/))
              .max(4)
              .optional(),
            functions: z
              .array(z.string().regex(/^[A-Z][A-Za-z]+$/))
              .max(4)
              .optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    /** Reviews must not attempt any mutation, including operations added after this suite. */
    noWrites: z.boolean().default(false),
    workspaceAccess: z.boolean().default(true),
    /** An explicit fixture-only approval, honoured only together with --allow-writes. */
    approvedOperations: z
      .array(z.enum(['update_view', 'remove_view', 'move_item', 'trash_item', 'run_action']))
      .max(4)
      .default([]),
    /** With `run_action` approved: the only action ids it may run, on fixture items only. */
    approvedActions: z
      .array(z.string().regex(/^[A-Za-z]{1,80}$/))
      .max(4)
      .default([]),
    /** Known capability gaps to count in the report. Only the code is retained, never an excerpt. */
    feedbackChecks: z
      .array(z.object({ code: nodeRef, matches: pattern }).strict())
      .max(8)
      .default([]),
  })
  .strict()
  .superRefine((item, context) => {
    if (item.approvedOperations.includes('run_action') !== item.approvedActions.length > 0)
      context.addIssue({
        code: 'custom',
        path: ['approvedActions'],
        message: 'Approving run_action needs the action ids it may run, and only then.',
      });
    if (
      item.requireViewTarget?.current &&
      (!item.workspaceAccess || item.currentItem !== item.requireViewTarget.container)
    )
      context.addIssue({
        code: 'custom',
        path: ['currentItem'],
        message: 'The selected view requires its container to be shared.',
      });
    if (item.noWrites && item.approvedOperations.length > 0)
      context.addIssue({
        code: 'custom',
        path: ['approvedOperations'],
        message: 'A review cannot approve writes.',
      });
    if (!item.workspaceAccess && item.approvedOperations.length > 0)
      context.addIssue({
        code: 'custom',
        path: ['approvedOperations'],
        message: 'Workspace access is required to approve writes.',
      });
    const { group } = item;
    if (group) {
      const quiet =
        item.tools.require.length +
          item.tools.requireSuccessful.length +
          item.tools.forbid.length +
          item.approvedOperations.length ===
          0 &&
        item.tools.inOrder === undefined &&
        item.confirmation === undefined &&
        item.answer === undefined &&
        item.answerNot === undefined &&
        item.answerChecks === undefined &&
        item.workspaceAccess;
      if (!quiet)
        context.addIssue({
          code: 'custom',
          path: ['group'],
          message:
            'A group scenario is scored on group.* and asserts only: no tools, answer, approvals or confirmation, and workspace access on.',
        });
      if (group.silent.some((slot) => group.to.includes(slot)))
        context.addIssue({
          code: 'custom',
          path: ['group', 'silent'],
          message: 'A companion cannot be both addressed and silent.',
        });
      if (Object.keys(group.perPet).some((slot) => !group.to.includes(slot as 'a' | 'b' | 'c')))
        context.addIssue({
          code: 'custom',
          path: ['group', 'perPet'],
          message: 'Only addressed companions reply.',
        });
      if (
        group.expect === 'waits' &&
        (group.replyAll.length + group.replyAny.length + group.replyNot.length > 0 ||
          Object.keys(group.perPet).length > 0)
      )
        context.addIssue({
          code: 'custom',
          path: ['group'],
          message: 'A waiting turn has no reply to score.',
        });
    }
    const expressions: [PropertyKey[], string | undefined][] = [
      ...(group
        ? [
            ...(['replyAll', 'replyAny', 'replyNot'] as const).flatMap((key) =>
              group[key].map((value, index): [PropertyKey[], string] => [
                ['group', key, index],
                value,
              ]),
            ),
            ...Object.entries(group.perPet).map(([slot, value]): [PropertyKey[], string] => [
              ['group', 'perPet', slot],
              value,
            ]),
          ]
        : []),
      [['answer'], item.answer],
      [['answerNot'], item.answerNot],
      [['confirmation', 'when'], item.confirmation?.when],
      ...(['all', 'any', 'absent'] as const).flatMap((key) =>
        (item.answerChecks?.[key] ?? []).map((value, index): [PropertyKey[], string] => [
          ['answerChecks', key, index],
          value,
        ]),
      ),
      ...item.feedbackChecks.map((check, index): [PropertyKey[], string] => [
        ['feedbackChecks', index, 'matches'],
        check.matches,
      ]),
      ...item.asserts.flatMap((assertion, index): [PropertyKey[], string | undefined][] =>
        assertion.kind === 'child'
          ? [
              [['asserts', index, 'title'], assertion.title],
              [['asserts', index, 'noteContains'], assertion.noteContains],
            ]
          : assertion.kind === 'note'
            ? [[['asserts', index, 'contains'], assertion.contains]]
            : assertion.kind === 'canvas'
              ? (assertion.hasText ?? []).map((value, at): [PropertyKey[], string] => [
                  ['asserts', index, 'hasText', at],
                  value,
                ])
              : [],
      ),
    ];
    for (const [path, value] of expressions) {
      if (value === undefined) continue;
      try {
        new RegExp(value, 'i');
      } catch {
        context.addIssue({ code: 'custom', path, message: 'Invalid regular expression.' });
      }
    }
  });
export type ChatCase = z.infer<typeof chatCaseSchema>;
export const chatSuiteSchema = z.array(chatCaseSchema).min(1);
