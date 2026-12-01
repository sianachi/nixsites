using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Nix.Persistence.Embeddings;

/// <summary>One retrievable passage of a file, shaped like a note chunk.</summary>
/// <param name="Heading">The heading trail above the passage, joined with " › "; empty before the first heading.</param>
/// <param name="Body">The passage text.</param>
/// <param name="Hash">Identifies the text an embedding was computed from.</param>
public sealed record FilePassage(string Heading, string Body, string Hash);

/// <summary>
/// Cuts text extracted from an uploaded file into passages the way the collaboration service cuts a
/// note: a heading starts a new passage, blocks are packed up to <see cref="ChunkChars"/>, and a
/// larger block is sliced.
/// </summary>
public static class FilePassages
{
    /// <summary>The most characters packed into one passage.</summary>
    public const int ChunkChars = 1_500;

    /// <summary>shortcut: passages past the first 1,000 are not retrievable; raise with write cost measured.</summary>
    public const int MaxChunks = 1_000;

    /// <summary>Paragraphs of plain or Markdown text; a Markdown <c>#</c> line is a heading.</summary>
    public static IReadOnlyList<(int Level, string Text)> TextBlocks(string text, bool markdown)
    {
        ArgumentNullException.ThrowIfNull(text);
        var blocks = new List<(int, string)>();
        var paragraph = new List<string>();
        void Flush()
        {
            if (paragraph.Count > 0)
            {
                blocks.Add((0, string.Join('\n', paragraph)));
                paragraph.Clear();
            }
        }

        foreach (var raw in text.Split('\n'))
        {
            var line = raw.TrimEnd();
            var level = markdown ? line.TakeWhile(character => character == '#').Count() : 0;
            if (level is >= 1 and <= 6 && line.Length > level && line[level] == ' ')
            {
                Flush();
                blocks.Add((level, line[(level + 1)..].Trim()));
            }
            else if (line.Length == 0)
            {
                Flush();
            }
            else
            {
                paragraph.Add(line);
            }
        }
        Flush();
        return blocks;
    }

    /// <summary>The top-level blocks of a nix-render tree (what the DOCX reader emits) as text.</summary>
    public static IReadOnlyList<(int Level, string Text)> RenderBlocks(JsonElement render)
    {
        var blocks = new List<(int, string)>();
        if (render.ValueKind != JsonValueKind.Object || !render.TryGetProperty("blocks", out var list) || list.ValueKind != JsonValueKind.Array)
        {
            return blocks;
        }
        foreach (var block in list.EnumerateArray())
        {
            var text = new StringBuilder();
            Collect(block, null, text);
            var level = block.TryGetProperty("kind", out var kind) && kind.GetString() == "heading"
                ? (block.TryGetProperty("level", out var number) && number.TryGetInt32(out var value) ? Math.Clamp(value, 1, 6) : 1)
                : 0;
            blocks.Add((level, text.ToString()));
        }
        return blocks;
    }

    // Run text joins directly; every other array element (paragraph, list item, row, cell) ends a line.
    private static void Collect(JsonElement element, string? name, StringBuilder text)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    if (property.Name == "text" && property.Value.ValueKind == JsonValueKind.String)
                    {
                        text.Append(property.Value.GetString());
                    }
                    else
                    {
                        Collect(property.Value, property.Name, text);
                    }
                }
                break;
            case JsonValueKind.Array:
                foreach (var child in element.EnumerateArray())
                {
                    Collect(child, name, text);
                    if (name != "runs")
                    {
                        text.Append('\n');
                    }
                }
                break;
        }
    }

    /// <summary>Packs blocks into passages. Level 0 is body text; 1 to 6 is a heading.</summary>
    public static IReadOnlyList<FilePassage> Pack(IEnumerable<(int Level, string Text)> blocks)
    {
        ArgumentNullException.ThrowIfNull(blocks);
        var passages = new List<FilePassage>();
        var trail = new List<string>();
        var heading = string.Empty;
        var parts = new List<string>();
        var size = 0;

        void Flush()
        {
            if (size == 0 || passages.Count >= MaxChunks)
            {
                return;
            }
            var body = string.Join('\n', parts);
            passages.Add(new FilePassage(heading, body, Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(heading + "\0" + body)))));
            parts.Clear();
            size = 0;
        }

        foreach (var (level, raw) in blocks)
        {
            var text = raw.Trim();
            if (level > 0)
            {
                Flush();
                while (trail.Count > level - 1)
                {
                    trail.RemoveAt(trail.Count - 1);
                }
                while (trail.Count < level - 1)
                {
                    trail.Add(string.Empty);
                }
                trail.Add(text);
                heading = string.Join(" › ", trail.Where(part => part.Length > 0));
                continue;
            }
            if (text.Length == 0)
            {
                continue;
            }
            if (size > 0 && size + text.Length > ChunkChars)
            {
                Flush();
            }
            for (var start = 0; start < text.Length; start += ChunkChars)
            {
                var slice = text.Substring(start, Math.Min(ChunkChars, text.Length - start));
                if (size > 0 && size + slice.Length > ChunkChars)
                {
                    Flush();
                }
                parts.Add(slice);
                size += slice.Length;
            }
        }
        Flush();
        return passages;
    }
}
