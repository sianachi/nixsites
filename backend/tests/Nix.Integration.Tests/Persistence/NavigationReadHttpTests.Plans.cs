using System.Globalization;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Nix.Integration.Tests.Harness;
using Nix.Persistence.Sql.Statements;
using Npgsql;

namespace Nix.Integration.Tests.Persistence;

public sealed partial class NavigationReadHttpTests
{
    private static Guid FixedMessage(int n) =>
        Guid.Parse($"abcd0000-0000-4000-8000-{n.ToString("D12", CultureInfo.InvariantCulture)}");

    [Fact]
    [Trait("Category", "PlanEvidence")]
    public async Task AFullFinalLevelIsOrderedByIdAndNoLaterLevelCanDisplaceIt()
    {
        var root = await PostMessageAsync(Item, "Thread head");
        var rootId = (await ReadAsync(root))["id"]!.GetValue<Guid>();
        var tenant = RawSql.Literal(M0SchemaSeed.Alpha.TenantId);
        var workspace = RawSql.Literal(M0SchemaSeed.Alpha.WorkspaceId);
        var principal = RawSql.Literal(M0SchemaSeed.Alpha.PrincipalId);
        var head = RawSql.Literal(rootId);
        var first = RawSql.Literal(FixedMessage(1));
        // Use the isolated integration-test database to force an otherwise
        // unreliable timestamp tie. All assertions use the actual runtime role.
        var seed = $$"""
            INSERT INTO item
                (id, tenant_id, workspace_id, type, parent_id, seq, properties, lifecycle_state,
                 purge_after, created_by, last_modified_by, created_at, last_modified_at)
            SELECT ('abcd0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
                   {{tenant}}, {{workspace}}, 'message',
                   CASE WHEN n = 3002 THEN {{first}} ELSE {{head}} END,
                   100000 + n, jsonb_build_object('title', 'Message ' || n, '$message',
                        jsonb_build_object('text', 'Message ' || n, 'to', '[]'::jsonb,
                            'author',jsonb_build_object('id',{{principal}},'kind','person','name','Tester'))::text),
                   'active', NULL, {{principal}}, {{principal}},
                   now() + CASE WHEN n = 3002 THEN interval '1 second' ELSE interval '0' END, now()
              FROM generate_series(1, 3002) AS n;

            WITH RECURSIVE chain AS (
                SELECT id AS descendant_id, id AS ancestor_id, parent_id, 0 AS depth
                  FROM item WHERE tenant_id = {{tenant}} AND seq BETWEEN 100001 AND 103002
                UNION ALL
                SELECT chain.descendant_id, parent.id, parent.parent_id, chain.depth + 1
                  FROM chain JOIN item parent ON parent.tenant_id = {{tenant}} AND parent.id = chain.parent_id
            )
            INSERT INTO item_closure (descendant_id, ancestor_id, tenant_id, workspace_id, depth)
            SELECT descendant_id, ancestor_id, {{tenant}}, {{workspace}}, depth FROM chain;

            ANALYZE item;
            ANALYZE item_closure;
            """;
        var connection = await fixture.OpenMigratorConnectionAsync();
        await using (connection.ConfigureAwait(false))
        {
            await RawSql.ExecuteAsync(connection, null, seed);
        }

        var thread = await ReadAsync($"{root}/thread");
        Assert.True(thread["older"]!.GetValue<bool>());
        var actual = thread["replies"]!.AsArray().Select(reply => reply!["id"]!.GetValue<Guid>()).ToArray();
        Assert.Equal(Enumerable.Range(2702, 300).Select(FixedMessage), actual);

        var seen = new List<Guid>();
        var cursors = new HashSet<string>(StringComparer.Ordinal);
        string? cursor = null;
        do
        {
            var url = $"/api/v1/items/{FixedMessage(2):D}/path";
            var page = await ReadAsync(cursor is null ? url : $"{url}?cursor={cursor}");
            var rows = page["siblings"]!.AsArray();
            Assert.InRange(rows.Count, 1, 400);
            seen.AddRange(rows.Where(row => row!["parentId"]!.GetValue<Guid>() == rootId)
                .Select(row => row!["id"]!.GetValue<Guid>()));
            cursor = page["nextCursor"]?.GetValue<string>();
            Assert.True(cursor is null || cursors.Add(cursor));
        }
        while (cursor is not null);
        Assert.Equal(Enumerable.Range(1, 3001).Select(FixedMessage), seen);

        var application = NixPersistenceHost.Create(fixture.ApplicationConnectionString);
        await using (application.ConfigureAwait(false))
        {
            var work = await application.BeginUnitOfWorkAsync(TestTenants.AlphaContext, Cancellation);
            await using (work.ConfigureAwait(false))
            {
                await ExplainAsync(work, "Replies", NavigationSql.Replies, rootId);
                await ExplainAsync(work, "Siblings", NavigationSql.Siblings, rootId);
                await ExplainAsync(work, "Hidden", NavigationSql.HiddenTitles, rootId);
                await ExplainAsync(work, "Trackers", NavigationSql.Habits, rootId);
                await ExplainAsync(work, "History", NavigationSql.HabitHistory, rootId);
            }
        }
    }

    private static async Task ExplainAsync(NixUnitOfWork work, string name, string sql, Guid rootId)
    {
        var connection = (NpgsqlConnection)work.DbContext.Database.GetDbConnection();
        var transaction = (NpgsqlTransaction)work.Transaction.GetDbTransaction();
#pragma warning disable CA2100 // Fixed production SQL with typed parameters, only in this isolated test.
        var command = new NpgsqlCommand("EXPLAIN (ANALYZE, BUFFERS) " + sql, connection, transaction);
#pragma warning restore CA2100
        await using (command.ConfigureAwait(false))
        {
            command.Parameters.AddWithValue("tenant_id", M0SchemaSeed.Alpha.TenantId);
            command.Parameters.AddWithValue("workspace", M0SchemaSeed.Alpha.WorkspaceId);
            command.Parameters.AddWithValue("closed_lock_ids", Array.Empty<Guid>());
            command.Parameters.AddWithValue("root", rootId);
            command.Parameters.AddWithValue("workspace_ids", new[] { M0SchemaSeed.Alpha.WorkspaceId });
            command.Parameters.AddWithValue("ids", Enumerable.Range(1, 50).Select(FixedMessage).ToArray());
            command.Parameters.AddWithValue("max", 2001);
            command.Parameters.AddWithValue("parents", new[] { rootId, M0SchemaSeed.Alpha.ItemId });
            command.Parameters.AddWithValue("limit", name == "Replies" ? 301 : 401);
            command.Parameters.AddWithValue("after", long.MinValue);
            var reader = await command.ExecuteReaderAsync(Cancellation);
            var plan = new StringBuilder();
            await using (reader.ConfigureAwait(false))
            {
                while (await reader.ReadAsync(Cancellation))
                {
                    plan.AppendLine(reader.GetString(0));
                }
            }

            var text = plan.ToString();
            Assert.Contains("Buffers:", text, StringComparison.Ordinal);
            Assert.Contains("Execution Time", text, StringComparison.Ordinal);
            TestContext.Current.TestOutputHelper?.WriteLine($"Navigation plan {name}\n{text}");
        }
    }
}
