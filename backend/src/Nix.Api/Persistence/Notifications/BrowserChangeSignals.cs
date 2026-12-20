using System.Data.Common;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Nix.Abstractions;
using Npgsql;

namespace Nix.Persistence.Notifications;

// A failed notification must never roll back a business write. Signal only after commit,
// without keeping the request context, a payload, or a reference to its connection.
[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by dependency injection.")]
internal sealed class BrowserChangeCommit(BrowserChangeSignals signals) : DbTransactionInterceptor
{
    public override Task TransactionCommittedAsync(
        DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
    {
        TransactionCommitted(transaction, eventData);
        return Task.CompletedTask;
    }

    public override void TransactionCommitted(DbTransaction transaction, TransactionEndEventData eventData)
    {
        if (eventData.Context is NixDbContext db && db.BrowserChangeTransaction == eventData.TransactionId)
        {
            signals.Publish();
        }
    }
}

[System.Diagnostics.CodeAnalysis.SuppressMessage("Performance", "CA1812", Justification = "Created by dependency injection.")]
internal sealed partial class BrowserChangeSignals(NpgsqlDataSource database, ILogger<BrowserChangeSignals> logger)
    : BackgroundService, IChangeWakeups
{
    private readonly Channel<bool> _pending = Channel.CreateBounded<bool>(new BoundedChannelOptions(1)
    {
        FullMode = BoundedChannelFullMode.DropWrite,
        SingleReader = true,
    });

    private TaskCompletionSource _next = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public Task NextSignal => Volatile.Read(ref _next).Task;

    internal void Publish() => _pending.Writer.TryWrite(true);

    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        Task.WhenAll(RunAsync(ListenAsync, stoppingToken), RunAsync(NotifyAsync, stoppingToken));

    private async Task RunAsync(Func<CancellationToken, Task> action, CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await action(stoppingToken).ConfigureAwait(false);
            }
            catch (Exception error) when (error is NpgsqlException or IOException or TimeoutException)
            {
                WakeupUnavailable(logger);
                await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken).ConfigureAwait(false);
            }
        }
    }

    private async Task ListenAsync(CancellationToken stoppingToken)
    {
        // One connection per host. It holds no transaction and never reads a tenant table.
        var connection = await database.OpenConnectionAsync(stoppingToken).ConfigureAwait(false);
        await using (connection.ConfigureAwait(false))
        {
            connection.Notification += OnNotification;
            try
            {
                using var listen = new NpgsqlCommand("LISTEN nix_browser_changes", connection);
                await listen.ExecuteNonQueryAsync(stoppingToken).ConfigureAwait(false);
                while (!stoppingToken.IsCancellationRequested)
                {
                    await connection.WaitAsync(stoppingToken).ConfigureAwait(false);
                }
            }
            finally
            {
                connection.Notification -= OnNotification;
            }
        }
    }

    private void OnNotification(object sender, NpgsqlNotificationEventArgs args)
    {
        if (args.Channel == "nix_browser_changes")
        {
            Interlocked.Exchange(ref _next, new(TaskCreationOptions.RunContinuationsAsynchronously)).TrySetResult();
        }
    }

    private async Task NotifyAsync(CancellationToken stoppingToken)
    {
        await _pending.Reader.ReadAsync(stoppingToken).ConfigureAwait(false);
        using var command = database.CreateCommand("NOTIFY nix_browser_changes");
        await command.ExecuteNonQueryAsync(stoppingToken).ConfigureAwait(false);
    }

    [LoggerMessage(1, LogLevel.Warning, "Live update signal unavailable. Subscriptions will reconcile periodically.")]
    private static partial void WakeupUnavailable(ILogger logger);
}
