using System.Text;
using Microsoft.AspNetCore.Http;
using Nix.Domain.Calendar;
using Nix.Domain.Items;
using Nix.Features.Calendar;
using Nix.Http;

namespace Nix.Tests.Features.Calendar;

/// <summary>[SEC] The iCalendar feed text: escaping, folding, and that only titles and times leave.</summary>
public sealed class CalendarFeedIcsTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 30, 12, 0, 0, TimeSpan.Zero);

    private static CalendarRow Row(string? title, string value, string? endValue = null, bool generated = false, Guid? item = null, string property = "due") =>
        new(new CalendarEntry(ItemId.From(item ?? Guid.NewGuid()), title, ItemId.From(Guid.NewGuid()), "Private container", property, value) { EndValue = endValue },
            generated, null);

    [Fact]
    public void Text_is_escaped_and_cannot_inject_a_property()
    {
        Assert.Equal("a\\\\b\\;c\\,d\\ne", CalendarFeedIcs.Escape("a\\b;c,d\ne"));

        var feed = CalendarFeedIcs.Render([Row("Hi\r\nATTENDEE:mailto:x@example.test", "2026-12-01")], Now);

        Assert.Contains("SUMMARY:Hi\\nATTENDEE:mailto:x@example.test\r\n", feed, StringComparison.Ordinal);
        Assert.DoesNotContain("\r\nATTENDEE", feed, StringComparison.Ordinal);
    }

    [Fact]
    public void A_date_property_key_cannot_inject_lines_through_the_uid()
    {
        var feed = CalendarFeedIcs.Render([Row("T", "2026-12-01", property: "d\r\nURL:https://evil.example\r\nEND:VCALENDAR")], Now);

        Assert.All(
            feed.Split("\r\n", StringSplitOptions.RemoveEmptyEntries).Where(line => !line.StartsWith(' ')),
            line => Assert.Matches("^(BEGIN|END|VERSION|PRODID|CALSCALE|UID|DTSTAMP|DTSTART|DTEND|SUMMARY)[:;]", line));
        Assert.DoesNotContain("evil", feed, StringComparison.Ordinal);
    }

    [Fact]
    public void Lines_fold_at_75_octets_without_splitting_a_character()
    {
        var title = string.Concat(Enumerable.Repeat("é中\U0001F600", 40));
        var folded = CalendarFeedIcs.Fold("SUMMARY:" + CalendarFeedIcs.Escape(title));

        var lines = folded.Split("\r\n");
        Assert.True(lines.Length > 2);
        Assert.All(lines, line => Assert.True(Encoding.UTF8.GetByteCount(line) <= 75, line));
        Assert.All(lines.Skip(1), line => Assert.StartsWith(" ", line, StringComparison.Ordinal));
        Assert.Equal("SUMMARY:" + title, string.Concat(lines.Select((line, index) => index == 0 ? line : line[1..])));
    }

    [Fact]
    public void An_all_day_entry_and_a_timed_entry_carry_only_a_title_and_times()
    {
        var feed = CalendarFeedIcs.Render(
        [
            Row("Filing", "2026-12-01"),
            Row("Standup", "2026-12-02T09:00:00+01:00[Europe/Paris]", "2026-12-02T09:30:00+01:00[Europe/Paris]"),
        ], Now);

        Assert.Contains("DTSTART;VALUE=DATE:20261201\r\nDTEND;VALUE=DATE:20261202\r\n", feed, StringComparison.Ordinal);
        Assert.Contains("DTSTART:20261202T080000Z\r\nDTEND:20261202T083000Z\r\n", feed, StringComparison.Ordinal);
        Assert.Contains("DTSTAMP:20261130T120000Z", feed, StringComparison.Ordinal);
        Assert.DoesNotContain("Private container", feed, StringComparison.Ordinal);
        Assert.All(
            feed.Split("\r\n", StringSplitOptions.RemoveEmptyEntries).Where(line => !line.StartsWith(' ')),
            line => Assert.Matches("^(BEGIN|END|VERSION|PRODID|CALSCALE|UID|DTSTAMP|DTSTART|DTEND|SUMMARY)[:;]", line));
    }

    [Fact]
    public void A_generated_occurrence_gets_its_own_uid_and_an_untitled_item_a_name()
    {
        var item = Guid.NewGuid();
        var feed = CalendarFeedIcs.Render([Row(null, "2026-12-01", generated: true, item: item), Row(" ", "2026-12-08", generated: true, item: item)], Now);

        var uids = feed.Split("\r\n").Where(line => line.StartsWith("UID:", StringComparison.Ordinal)).ToList();
        Assert.Equal(2, uids.Distinct().Count());
        Assert.Contains("SUMMARY:Untitled", feed, StringComparison.Ordinal);
    }

    [Fact]
    public void A_value_that_is_not_a_date_is_left_out_rather_than_breaking_the_feed()
    {
        var feed = CalendarFeedIcs.Render([Row("Odd", "garbage"), Row("Odd too", "2026-13-45")], Now);

        Assert.DoesNotContain("VEVENT", feed, StringComparison.Ordinal);
        Assert.StartsWith("BEGIN:VCALENDAR\r\n", feed, StringComparison.Ordinal);
        Assert.EndsWith("END:VCALENDAR\r\n", feed, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("/public/v1/calendar/SECRETSECRETSECRETSECRETSECRETSECRETSECRET123.ics", "/public/v1/calendar/{redacted}")]
    [InlineData("/public/v1/links/abc.def", "/public/v1/links/{redacted}")]
    [InlineData("/api/v1/items", "/api/v1/items")]
    public void A_public_route_token_never_reaches_the_rate_limit_log(string path, string expected) =>
        Assert.Equal(expected, RateLimitRefusal.LoggablePath(new PathString(path)));
}
