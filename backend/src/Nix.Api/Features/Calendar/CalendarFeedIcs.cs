using System.Globalization;
using System.Text;
using Nix.Domain.Calendar;

namespace Nix.Features.Calendar;

/// <summary>
/// Writes an iCalendar (RFC 5545) feed of titles and times. Nothing else about an item is written:
/// no description, location, attendees or links.
/// </summary>
public static class CalendarFeedIcs
{
    private const int MaximumLineOctets = 75;

    /// <summary>Renders the feed; every entry becomes one all-day or timed VEVENT.</summary>
    public static string Render(IEnumerable<CalendarRow> rows, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(rows);
        var lines = new List<string>
        {
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Nix//Calendar feed//EN",
            "CALSCALE:GREGORIAN",
        };
        var stamp = now.UtcDateTime.ToString("yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture);
        foreach (var row in rows)
        {
            var entry = row.Entry;
            if (!TryWhen(entry, out var start, out var end))
            {
                continue;
            }

            lines.Add("BEGIN:VEVENT");
            // A generated occurrence shares its item with the rest of its series, so its date joins the UID.
            lines.Add($"UID:{entry.ItemId.Value:N}-{Tag(entry.DateProperty)}{(row.Generated ? "-" + Tag(entry.Value[..Math.Min(10, entry.Value.Length)]) : string.Empty)}@nix");
            lines.Add($"DTSTAMP:{stamp}");
            lines.Add(start);
            if (end is not null)
            {
                lines.Add(end);
            }

            lines.Add($"SUMMARY:{Escape(string.IsNullOrWhiteSpace(entry.Title) ? "Untitled" : entry.Title)}");
            lines.Add("END:VEVENT");
        }

        lines.Add("END:VCALENDAR");
        var text = new StringBuilder();
        foreach (var line in lines)
        {
            text.Append(Fold(line)).Append("\r\n");
        }

        return text.ToString();
    }

    // Workspace data (a property key, a value prefix) never reaches the UID raw: a hash keeps it unique and inert.
    private static string Tag(string value) =>
        Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(value)))[..16];

    /// <summary>RFC 5545 section 3.3.11 TEXT escaping; control characters are dropped so a title cannot add a property.</summary>
    public static string Escape(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        var escaped = new StringBuilder(value.Length);
        foreach (var character in value)
        {
            switch (character)
            {
                case '\\': escaped.Append("\\\\"); break;
                case ';': escaped.Append("\\;"); break;
                case ',': escaped.Append("\\,"); break;
                case '\n': escaped.Append("\\n"); break;
                case '\r': break;
                default:
                    if (!char.IsControl(character))
                    {
                        escaped.Append(character);
                    }

                    break;
            }
        }

        return escaped.ToString();
    }

    /// <summary>Folds a content line at 75 octets, never inside a UTF-8 sequence; each continuation starts with a space.</summary>
    public static string Fold(string line)
    {
        ArgumentNullException.ThrowIfNull(line);
        var folded = new StringBuilder();
        var octets = 0;
        foreach (var rune in line.EnumerateRunes())
        {
            var size = rune.Utf8SequenceLength;
            if (octets + size > MaximumLineOctets)
            {
                folded.Append("\r\n ");
                octets = 1;
            }

            folded.Append(rune.ToString());
            octets += size;
        }

        return folded.ToString();
    }

    private static bool TryWhen(CalendarEntry entry, out string start, out string? end)
    {
        start = string.Empty;
        end = null;
        if (entry.Kind == CalendarEntryKind.Date)
        {
            if (!TryDay(entry.Value, out var day))
            {
                return false;
            }

            start = $"DTSTART;VALUE=DATE:{day:yyyyMMdd}";
            // shortcut: a day-only end is read as the last day of the span (DTEND is exclusive); upgrade if the calendar view proves it is exclusive.
            var last = entry.EndValue is not null && TryDay(entry.EndValue, out var endDay) && endDay >= day ? endDay : day;
            end = $"DTEND;VALUE=DATE:{last.AddDays(1):yyyyMMdd}";
            return true;
        }

        if (!TryInstant(entry.Value, out var from))
        {
            return false;
        }

        start = $"DTSTART:{from:yyyyMMdd'T'HHmmss'Z'}";
        if (entry.EndValue is not null && TryInstant(entry.EndValue, out var to) && to >= from)
        {
            end = $"DTEND:{to:yyyyMMdd'T'HHmmss'Z'}";
        }

        return true;
    }

    private static bool TryDay(string value, out DateOnly day) =>
        DateOnly.TryParseExact(value.Length >= 10 ? value[..10] : value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out day);

    // The bracketed zone is dropped: the offset in front of it already names the instant.
    private static bool TryInstant(string value, out DateTime utc)
    {
        var bracket = value.IndexOf('[', StringComparison.Ordinal);
        var text = bracket >= 0 ? value[..bracket] : value;
        utc = default;
        if (text.Length < 16
            || !DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var moment))
        {
            return false;
        }

        utc = moment.UtcDateTime;
        return true;
    }
}
