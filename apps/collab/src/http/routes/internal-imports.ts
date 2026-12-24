import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { importBodyProblem } from '../../imports/bodies.ts';
import { CoreImportError } from '../../imports/core.ts';
import type { RouteDependencies } from '../context.ts';
import { internalCaller } from '../auth.ts';
import { isUuid, stringHeader } from '../params.ts';
import { problem } from '../replies.ts';

/** The worker-facing body writes for staged document imports. Internal only. */
export function registerInternalImportRoutes(app: FastifyInstance, deps: RouteDependencies): void {
  const importBodies = deps.importBodies;
  if (importBodies !== undefined) {
    app.post(
      '/internal/imports/:importId/bodies',
      { bodyLimit: 16 * 1024 * 1024 },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { importId } = request.params as { importId: string };
        const jobId = stringHeader(request, 'x-nix-worker-job-id');
        const executionId = stringHeader(request, 'x-nix-worker-execution-id');
        if (
          !internalCaller(request, deps.internalSecret) ||
          !isUuid(importId) ||
          jobId === null ||
          executionId === null
        ) {
          return problem(reply, 404, 'import_not_found', 'No such staged import is available.');
        }
        try {
          return await reply.send(
            await importBodies.write({
              importId,
              jobId,
              executionId,
              body: request.body,
            }),
          );
        } catch (error) {
          if (error instanceof CoreImportError) {
            return problem(reply, error.status, error.code, error.message);
          }
          const refusal = importBodyProblem(error);
          if (refusal !== null) {
            return problem(reply, refusal.status, refusal.code, refusal.message);
          }
          throw error;
        }
      },
    );
  }
}
