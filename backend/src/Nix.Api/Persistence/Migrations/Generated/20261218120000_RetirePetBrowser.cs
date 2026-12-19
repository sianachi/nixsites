using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

/// <summary>Revoke pilot sessions and close unfinished browser work without replaying a possible submission.</summary>
[DbContext(typeof(NixDbContext))]
[Migration("20261218120000_RetirePetBrowser")]
public sealed class RetirePetBrowser : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            DELETE FROM pet_connector_grant WHERE provider = 'browser-site';

            UPDATE automation_rule
               SET enabled = false, disabled_reason = 'browser_retired', revision = revision + 1,
                   updated_at = greatest(updated_at, now())
             WHERE enabled AND EXISTS (
                SELECT FROM jsonb_array_elements(actions) a
                 WHERE a->>'type' = 'start_pet_run'
                   AND a->'abilities' ?| ARRAY['browser.browse','browser.search','browser.submitForm']);

            -- Keep receipts and step order. Outcomes in flight need human review, even for a
            -- mixed job in which a different external effect was being applied at shutdown.
            WITH pilot AS (
                SELECT ARRAY['browser.browse','browser.search','browser.submitForm'] AS names
            ), affected AS (
                SELECT r.id, r.state, r.state->'plan' AS plan,
                       coalesce(nullif(r.state->'proposals','null'), '[]') AS proposals,
                       coalesce(nullif(r.state#>'{plan,steps}','null'), '[]') AS steps
                  FROM pet_run r, pilot
                 WHERE r.status NOT IN ('completed', 'cancelled', 'review_required')
                   AND (r.abilities && pilot.names OR r.state->'addedAbilities' ?| pilot.names
                     OR r.state#>>'{question,ability}' = ANY(pilot.names)
                     OR jsonb_path_query_array(r.state, '$.proposals[*].capability') ?| pilot.names
                     OR jsonb_path_query_array(r.state, '$.plan.steps[*].capability') ?| pilot.names)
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
               SET status = 'cancelled', cancellation_requested = true, result = NULL,
                   error_code = 'job_cancelled', error_detail = 'Browser actions have been retired.',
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
        // A binary rollback cannot restore revoked credentials, approvals or cancelled external work.
    }
}
