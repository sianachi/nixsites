using Microsoft.EntityFrameworkCore;
using Nix.Abstractions;
using Nix.Domain.Items;
using Nix.Domain.Tenancy;
using Nix.Persistence.Sql;
using Nix.Persistence.Sql.Statements;
using Npgsql;
using static Nix.Persistence.Sql.NixParameter;

namespace Nix.Persistence.Receipts;

/// <summary>Receipts use the same connection, transaction, and SET LOCAL context as item commands.</summary>
public sealed class OperationReceiptStore(NixDbContext database, NixSqlExecutor sql, INixSessionContextAccessor session) : IOperationReceiptStore
{
    private NixSessionContext Context => session.Current
        ?? throw new InvalidOperationException("Operation receipts require an authenticated unit of work.");

    /// <inheritdoc />
    public ValueTask LockOperationAsync(Guid operationId, CancellationToken cancellationToken) =>
        new AdvisoryLocks(database).LockOperationReceiptAsync(
            Context.TenantId.Value, Context.PrincipalId.Value, operationId, cancellationToken);

    /// <inheritdoc />
    public async ValueTask<OperationReceipt?> FindAsync(Guid operationId, CancellationToken cancellationToken)
    {
        await foreach (var receipt in sql.QueryAsync<OperationReceipt, ReceiptMapper>(OperationReceiptSql.FindReceipt,
            default, OperationParameters(operationId), cancellationToken).ConfigureAwait(false))
        {
            return receipt;
        }
        return null;
    }

    /// <inheritdoc />
    public async ValueTask<long?> LockItemRevisionAsync(WorkspaceId workspaceId, ItemId itemId, CancellationToken cancellationToken)
    {
        _ = await sql.ExecuteAsync(OperationReceiptSql.FlushPending, null, cancellationToken).ConfigureAwait(false);
        var found = await sql.ScalarAsync<Guid>(OperationReceiptSql.LockItem,
            ItemParameters(workspaceId, itemId), cancellationToken).ConfigureAwait(false);
        if (found is null)
        {
            return null;
        }
        return await sql.ScalarAsync<long>(OperationReceiptSql.ItemRevision,
            ItemParameters(workspaceId, itemId), cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async ValueTask SaveAsync(Guid operationId, WorkspaceId workspaceId, string fingerprint, string response, CancellationToken cancellationToken) =>
        _ = await sql.ExecuteAsync(OperationReceiptSql.SaveReceipt,
            [.. OperationParameters(operationId), Uuid("workspace_id", workspaceId.Value),
                NixParameter.Text("fingerprint", fingerprint),
                NixParameter.Text("response", response)], cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask BeginMutationAsync(CancellationToken cancellationToken) =>
        await Transaction.CreateSavepointAsync("operation_receipt_mutation", cancellationToken).ConfigureAwait(false);

    /// <inheritdoc />
    public async ValueTask EndMutationAsync(bool accepted, CancellationToken cancellationToken)
    {
        if (!accepted)
        {
            await Transaction.RollbackToSavepointAsync("operation_receipt_mutation", cancellationToken).ConfigureAwait(false);
            database.ChangeTracker.Clear();
        }
        await Transaction.ReleaseSavepointAsync("operation_receipt_mutation", cancellationToken).ConfigureAwait(false);
    }

    private Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction Transaction => database.Database.CurrentTransaction
        ?? throw new InvalidOperationException("Operation receipts require an active transaction.");

    private NpgsqlParameter[] OperationParameters(Guid operationId) =>
        [Uuid("tenant_id", Context.TenantId.Value), Uuid("principal_id", Context.PrincipalId.Value), Uuid("operation_id", operationId)];

    private NpgsqlParameter[] ItemParameters(WorkspaceId workspaceId, ItemId itemId) =>
        [Uuid("tenant_id", Context.TenantId.Value), Uuid("workspace_id", workspaceId.Value), Uuid("item_id", itemId.Value)];

    private readonly struct ReceiptMapper : INixRowMapper<OperationReceipt>
    {
        public OperationReceipt Map(NpgsqlDataReader reader) => new(reader.GetGuid(0), reader.GetString(1), reader.GetString(2));
    }
}
