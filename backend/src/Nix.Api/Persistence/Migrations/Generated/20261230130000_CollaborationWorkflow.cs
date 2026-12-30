using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Nix.Persistence.Migrations.Generated;

[DbContext(typeof(NixDbContext))]
[Migration("20261230130000_CollaborationWorkflow")]
public sealed class CollaborationWorkflow : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql(CollaborationSecuritySql.Create);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // Downgrade discards review history, thread actions, access requests and personal triage.
        // Original comments, documents, tasks, workspace grants and invitations are unaffected.
        migrationBuilder.Sql("""
            ALTER TRIGGER note_comment_revision_limit ON note_comment RENAME TO note_comment_bounded;
            DROP TRIGGER collaboration_notice ON collaboration_event;
            DROP FUNCTION nix_queue_collaboration_notice();
            DELETE FROM scheduled_trigger WHERE source = 'note.collaboration';
            DROP TRIGGER collaboration_publication ON site_activation;
            DROP FUNCTION nix_collaboration_publication();
            DROP TRIGGER collaboration_edits ON content_update;
            DROP FUNCTION nix_collaboration_edits();
            DROP TRIGGER collaboration_comments ON note_comment;
            DROP FUNCTION nix_collaboration_comments();
            DROP TABLE collaboration_state, collaboration_event, workspace_access_request;
            """);
    }
}
