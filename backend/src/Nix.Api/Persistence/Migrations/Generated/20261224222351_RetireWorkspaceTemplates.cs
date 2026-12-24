using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Stop pending work on retired operations while retaining private content, isolation and completed receipts.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261224222351_RetireWorkspaceTemplates")]
public sealed class RetireWorkspaceTemplates : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            -- Revoke active leases before closing the stages. Keep the legacy tables, their
            -- foreign keys and forced RLS. Clearing item.template_id would publish hidden rows.
            UPDATE worker_job
               SET status = 'cancelled', cancellation_requested = true,
                   error_code = 'job_cancelled', error_detail = 'This workspace operation has been retired.',
                   lease_owner = NULL, lease_until = NULL, completed_at = now(), updated_at = now()
             WHERE kind IN ('template.preview', 'template.commit', 'template.files.copy')
               AND status IN ('queued', 'running');

            UPDATE document_import
               SET status = 'cancelled', failure_code = 'operation_retired',
                   completed_at = now(), updated_at = now()
             WHERE purpose IN ('template_user', 'template_managed')
               AND status NOT IN ('completed', 'failed', 'cancelled');

            UPDATE template_application SET state = 'aborted', finalized_at = now()
             WHERE state = 'provisioning';
            UPDATE template_operation SET state = 'aborted', finalized_at = now()
             WHERE state = 'provisioning';

            UPDATE automation_rule
               SET enabled = false, disabled_reason = 'operation_retired', revision = revision + 1,
                   updated_at = greatest(updated_at, now())
             WHERE enabled AND EXISTS (
                SELECT FROM jsonb_array_elements(actions) a
                 WHERE a->>'type' = 'create_from_template'
                    OR (a->>'type' = 'start_pet_run' AND a->'abilities' ?| ARRAY[
                        'workspace.list_templates','workspace.read_template',
                        'workspace.apply_template','workspace.save_as_template']));

            -- A mixed run might have started another effect. Retain its receipts and flag
            -- uncertain outcomes for review. Match only typed capabilities and action ids.
            WITH operations AS (
                SELECT ARRAY['workspace.list_templates','workspace.read_template',
                             'workspace.apply_template','workspace.save_as_template'] AS names,
                       ARRAY['ListTemplates','GetTemplate','GetTemplateItem','PreviewTemplateCapture',
                             'PreflightTemplateApplication','DeleteTemplate','GetTemplateImport',
                             'BeginTemplateImport','PreviewTemplateImport','CommitTemplateImport',
                             'CancelTemplateImport','RunItemQuery'] AS actions
            ), affected AS (
                SELECT r.id, r.state, r.state->'plan' AS plan,
                       coalesce(nullif(r.state->'proposals','null'), '[]') AS proposals,
                       coalesce(nullif(r.state#>'{plan,steps}','null'), '[]') AS steps
                  FROM pet_run r, operations o
                 WHERE r.status NOT IN ('completed', 'cancelled', 'review_required')
                   AND (r.abilities && o.names OR r.state->'addedAbilities' ?| o.names
                     OR r.state#>>'{question,ability}' = ANY(o.names)
                     OR jsonb_path_query_array(r.state, '$.proposals[*].capability') ?| o.names
                     OR jsonb_path_query_array(r.state, '$.plan.steps[*].capability') ?| o.names
                     OR jsonb_path_query_array(r.state,
                         '$.proposals[*] ? (@.capability == "nix.action").preview.operationId') ?| o.actions
                     OR jsonb_path_query_array(r.state,
                         '$.plan.steps[*] ? (@.capability == "nix.action").arguments.operationId') ?| o.actions)
            ), resolved AS (
                SELECT a.*,
                       CASE WHEN EXISTS (SELECT FROM jsonb_array_elements(proposals || steps) e
                                          WHERE e->>'status' IN ('applying','undo_applying','unknown'))
                            THEN 'review_required' ELSE 'cancelled' END AS final_status
                  FROM affected a
            ), retired AS (
                UPDATE pet_run r
                   SET status = a.final_status, revision = revision + 1, updated_at = greatest(r.updated_at, now()),
                       state = (a.state - 'question' - 'activeJobId' - 'undoResumeStatus' - 'revisionFeedback')
                         || jsonb_build_object('proposals', coalesce((
                              SELECT jsonb_agg(CASE
                                WHEN e->>'status' IN ('applying','undo_applying') THEN e || '{"status":"unknown"}'
                                WHEN e->>'status' = 'undo_pending' THEN (e - 'undoId') || '{"status":"applied"}'
                                WHEN e->>'status' IN ('pending','approved') THEN e || '{"status":"declined"}'
                                ELSE e END ORDER BY n)
                              FROM jsonb_array_elements(a.proposals) WITH ORDINALITY AS p(e,n)), '[]'::jsonb))
                         || CASE WHEN jsonb_typeof(a.plan) = 'object' THEN
                              jsonb_build_object('plan', a.plan || jsonb_build_object('status', a.final_status, 'steps', coalesce((
                                SELECT jsonb_agg(CASE
                                  WHEN e->>'status' IN ('applying','undo_applying') THEN e || '{"status":"unknown"}'
                                  WHEN e->>'status' IN ('pending','claimed') THEN e || '{"status":"cancelled"}'
                                  ELSE e END ORDER BY n)
                                FROM jsonb_array_elements(a.steps) WITH ORDINALITY AS p(e,n)), '[]'::jsonb)))
                            ELSE '{}'::jsonb END
                  FROM resolved a WHERE r.id = a.id RETURNING r.id, r.tenant_id
            ), revoked AS (
                UPDATE pet_plan_decision_context c SET revoked_at = now()
                  FROM retired r WHERE c.run_id = r.id AND c.tenant_id = r.tenant_id
                   AND c.revoked_at IS NULL AND c.consumed_at IS NULL
            )
            UPDATE worker_job j
               SET status = 'cancelled', cancellation_requested = true,
                   error_code = 'job_cancelled', error_detail = 'This run used a retired workspace operation.',
                   lease_owner = NULL, lease_until = NULL, completed_at = now(), updated_at = now()
              FROM retired r
             WHERE j.tenant_id = r.tenant_id AND j.kind IN ('pet.advance','pet.plan.advance')
               AND j.status IN ('queued','running') AND j.payload->>'runId' = r.id::text;
            """);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // Neither a binary rollback nor a retry can safely replay a cancelled job or restore approval.
    }
}
