using System.Diagnostics.Metrics;
using System.Globalization;

// Opt-in, local benchmark probe. No API reference, credentials, tags or tenant data.
// The harness uses the same binary on both Release hosts, including the pinned control.
internal static class StartupHook
{
    private const string Pending = "db.client.connection.npgsql.pending_requests";
    private const string TimeoutCount = "db.client.connection.npgsql.timeouts";
    private const string Leases = "db.client.connection.count";
    private static readonly MeterListener Listener = new();
    private static long pending, leased, timeouts, queued;
    private static int seen;
    private static bool observed;

    public static void Initialize()
    {
        var file = Environment.GetEnvironmentVariable("NAV_POOL_OUTPUT");
        if (string.IsNullOrWhiteSpace(file))
        {
            return;
        }
        Listener.InstrumentPublished = (instrument, listener) =>
        {
            if (instrument.Name is Pending or TimeoutCount or Leases)
            {
                if (instrument.Name == Pending)
                {
                    observed = instrument.IsObservable;
                    Interlocked.Exchange(ref seen, 1);
                }
                listener.EnableMeasurementEvents(instrument);
            }
        };
        Listener.SetMeasurementEventCallback<int>((instrument, value, tags, _) => Measure(instrument, value, tags));
        Listener.SetMeasurementEventCallback<long>((instrument, value, tags, _) => Measure(instrument, value, tags));
        Listener.Start();
        _ = SampleAsync(file);
    }

    private static void Measure(Instrument instrument, long value, ReadOnlySpan<KeyValuePair<string, object?>> tags)
    {
        switch (instrument.Name)
        {
            case Pending:
                if (!observed && value > 0)
                {
                    Interlocked.Add(ref queued, value);
                }
                Interlocked.Add(ref pending, value);
                break;
            case TimeoutCount:
                if (instrument.IsObservable)
                    Interlocked.Exchange(ref timeouts, value);
                else
                    Interlocked.Add(ref timeouts, value);
                break;
            case Leases:
                foreach (var tag in tags)
                {
                    if (tag.Key == "db.client.connection.state" && tag.Value is "used")
                    {
                        Interlocked.Add(ref leased, value);
                    }
                }
                break;
        }
    }

    private static async Task SampleAsync(string file)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(100));
        using var output = new StreamWriter(file, append: false) { AutoFlush = true };
        while (await timer.WaitForNextTickAsync().ConfigureAwait(false))
        {
            if (observed) Interlocked.Exchange(ref pending, 0);
            Interlocked.Exchange(ref leased, 0);
            Listener.RecordObservableInstruments();
            var at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            output.WriteLine(string.Create(CultureInfo.InvariantCulture,
                $"{at},{seen},{pending},{leased},{timeouts},{(observed ? -1 : queued)}"));
        }
    }
}
