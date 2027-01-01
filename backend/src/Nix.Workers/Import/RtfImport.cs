using System.Globalization;
using System.Text;
using Nix.Workers.Render;

namespace Nix.Workers.Import;

/// <summary>
/// Reads RTF text with bold, italic, underline, strike, super and subscript, paragraphs, unicode and
/// code-page escapes, links and outline-level headings. Pictures, objects, fonts, styles and other
/// destinations are skipped. Group nesting is capped at <see cref="ImportBuild.MaxNesting"/>.
/// shortcut: tables and list numbering come through as text (cells separated by tabs); the style sheet is not read.
/// </summary>
internal static class RtfImport
{
    public const string MediaType = "application/rtf";

    private static readonly HashSet<string> SkippedDestinations = new(StringComparer.Ordinal)
    {
        "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "headerl", "headerr", "headerf", "footerl", "footerr", "footerf",
        "generator", "listtable", "listoverridetable", "rsidtbl", "themedata", "datastore", "colorschememapping", "latentstyles", "xmlnstbl",
        "fldinst", "bkmkstart", "bkmkend", "shpinst", "nonshppict", "private", "revtbl", "pgptbl", "mmathPr", "wgrffmtfilter", "userprops",
    };

    // Windows-1252 from 0x80; the cells the code page leaves unassigned stay as the control codes.
    private const string Cp1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

    private sealed record State(bool Bold, bool Italic, bool Underline, bool Strike, bool Sup, bool Sub, bool Skip, string? Href, int UnicodeSkip);

    public static ImportPlan Parse(ImportSource source, ImportPlanLimits limits, CancellationToken cancellationToken)
    {
        var data = ImportPlanner.ReadFileBounded(source.Path, limits.MaxBodyBytes);
        if (!data.AsSpan().StartsWith("{\\rtf"u8))
        {
            throw new ImportPlanException("RTF input does not start with an RTF signature");
        }
        var loss = new List<string> { "RTF fonts, colours, styles, tables and page layout are not preserved." };
        var blocks = new Reader(data, loss, cancellationToken).Read();
        return new ImportPlan
        {
            Version = ImportPlan.CurrentVersion,
            Format = "rtf",
            Title = source.Title,
            SourceSha256 = source.Sha256,
            Items = [ImportBuild.Note("root", null, 0, source.Title, ImportBuild.Render(blocks, limits.MaxPlanBytes)), ImportPlanner.OriginalItem(source, MediaType, 0)],
            Loss = loss,
        };
    }

    private sealed class Reader(byte[] data, List<string> loss, CancellationToken cancellationToken)
    {
        private readonly List<Block> _blocks = [];
        private readonly List<Run> _runs = [];
        private readonly Stack<State> _stack = new();
        private readonly List<byte> _pending = [];
        private readonly StringBuilder _field = new();
        private State _state = new(false, false, false, false, false, false, false, null, 0);
        private Encoding? _codePage;
        private int _outline = -1;
        private int _unicodeCount = 1;
        private bool _inFieldInstruction;
        private int _fieldDepth;
        private string? _fieldHref;
        private readonly List<string> _notes = [];
        private readonly StringBuilder _note = new();
        private bool _inNote;
        private int _noteDepth;
        private int _references;
        private int _indent;
        private List<List<Run>>? _row;
        private bool _rowRuled;
        private int _cells;
        private long _padded;
        private readonly List<Row> _table = [];
        private readonly List<(Block List, int Level, bool Ordered)> _lists = [];
        private readonly List<int> _indents = [];

        public List<Block> Read()
        {
            var index = 0;
            var tick = 0;
            while (index < data.Length)
            {
                if ((++tick & 0x3fff) == 0)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                }
                var c = (char)data[index];
                switch (c)
                {
                    case '{':
                        FlushBytes();
                        if (_stack.Count >= ImportBuild.MaxNesting)
                        {
                            throw new ImportPlanException($"RTF group nesting exceeds {ImportBuild.MaxNesting} levels");
                        }
                        _stack.Push(_state);
                        index++;
                        if (index < data.Length && data[index] == '\\' && index + 1 < data.Length && data[index + 1] == '*')
                        {
                            _state = _state with { Skip = true };
                        }
                        break;
                    case '}':
                        FlushBytes();
                        if (_inFieldInstruction && _stack.Count == _fieldDepth)
                        {
                            _inFieldInstruction = false;
                            _fieldHref = Href(_field.ToString());
                        }
                        if (_inNote && _stack.Count == _noteDepth)
                        {
                            _inNote = false;
                            _notes.Add(_note.ToString().Trim());
                        }
                        _state = _stack.Count > 0 ? _stack.Pop() : _state;
                        index++;
                        break;
                    case '\\':
                        index = Control(index + 1);
                        break;
                    case '\r' or '\n':
                        index++;
                        break;
                    default:
                        FlushBytes();
                        Text(Decode(data[index]));
                        index++;
                        break;
                }
            }
            FlushBytes();
            EndParagraph();
            FlushTable();
            if (_notes.Count > 0)
            {
                ImportBuild.AppendNotes(_blocks, _notes);
                loss.Add("RTF footnotes are listed at the end of the note as plain text.");
            }
            return _blocks;
        }

        private static string? Href(string instruction)
        {
            var trimmed = instruction.Trim();
            if (!trimmed.StartsWith("HYPERLINK", StringComparison.OrdinalIgnoreCase))
            {
                return null;
            }
            var first = trimmed.IndexOf('"', StringComparison.Ordinal);
            var last = trimmed.LastIndexOf('"');
            return first >= 0 && last > first ? ImportBuild.SafeHref(trimmed[(first + 1)..last]) : null;
        }

        private static char Decode(byte value) => value is >= 0x80 and <= 0x9f ? Cp1252[value - 0x80] : (char)value;

        private int Control(int index)
        {
            if (index >= data.Length)
            {
                return index;
            }
            var c = (char)data[index];
            if (c == '\'')
            {
                if (index + 2 < data.Length && byte.TryParse(Encoding.ASCII.GetString(data, index + 1, 2), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var value))
                {
                    if (_state.UnicodeSkip > 0)
                    {
                        _state = _state with { UnicodeSkip = _state.UnicodeSkip - 1 };
                    }
                    else if (!_state.Skip)
                    {
                        _pending.Add(value);
                    }
                    return index + 3;
                }
                return index + 1;
            }
            if (!char.IsAsciiLetter(c))
            {
                FlushBytes();
                switch (c)
                {
                    case '\\' or '{' or '}':
                        Text(c);
                        break;
                    case '~':
                        Text(' ');
                        break;
                    case '_':
                        Text('-');
                        break;
                    case '*':
                        _state = _state with { Skip = true };
                        break;
                }
                return index + 1;
            }
            FlushBytes();
            var start = index;
            while (index < data.Length && char.IsAsciiLetter((char)data[index]))
            {
                index++;
            }
            var word = Encoding.ASCII.GetString(data, start, index - start);
            var negative = index < data.Length && data[index] == '-';
            var digits = index + (negative ? 1 : 0);
            var end = digits;
            while (end < data.Length && char.IsAsciiDigit((char)data[end]) && end - digits < 10)
            {
                end++;
            }
            int? number = end > digits && int.TryParse(Encoding.ASCII.GetString(data, digits, end - digits), CultureInfo.InvariantCulture, out var parsed) ? (negative ? -parsed : parsed) : null;
            index = end;
            if (index < data.Length && data[index] == ' ')
            {
                index++;
            }
            return Word(word, number, index);
        }

        private int Word(string word, int? number, int index)
        {
            var on = number != 0;
            if (SkippedDestinations.Contains(word) && word != "fldinst")
            {
                if (word is "pict" or "object")
                {
                    loss.Add("RTF pictures and embedded objects are not imported.");
                }
                _state = _state with { Skip = true };
                return index;
            }
            switch (word)
            {
                case "fldinst":
                    _inFieldInstruction = true;
                    _fieldDepth = _stack.Count;
                    _field.Clear();
                    _state = _state with { Skip = false };
                    break;
                case "fldrslt":
                    _state = _state with { Href = _fieldHref, Skip = false };
                    break;
                case "footnote":
                    _inNote = true;
                    _noteDepth = _stack.Count;
                    _note.Clear();
                    _state = _state with { Skip = false };
                    break;
                case "chftn":
                    if (!_inNote)
                    {
                        _references++;
                        Text(string.Create(CultureInfo.InvariantCulture, $"[{_references}]"));
                    }
                    break;
                case "bin":
                    return Math.Min(data.Length, index + Math.Max(0, number ?? 0));
                case "ansicpg":
                    _codePage = CodePage(number ?? 1252);
                    break;
                case "uc":
                    _unicodeCount = Math.Max(0, number ?? 1);
                    _state = _state with { UnicodeSkip = 0 };
                    break;
                case "u":
                    var code = (number ?? 0) < 0 ? (number ?? 0) + 65536 : number ?? 0;
                    Text((char)code);
                    _state = _state with { UnicodeSkip = _unicodeCount };
                    break;
                case "par" or "sect" or "page":
                    if (_inNote)
                    {
                        _note.Append(' ');
                    }
                    else if (_row is not null)
                    {
                        if (_runs.Count > 0 && _runs[^1].Text != "\n")
                        {
                            _runs.Add(new Run { Text = "\n" });
                        }
                    }
                    else
                    {
                        EndParagraph();
                    }
                    break;
                case "trowd":
                    EndParagraph(keepTable: true);
                    _row = [];
                    _rowRuled = false;
                    break;
                case "clbrdrb":
                    _rowRuled = true;
                    break;
                case "cell":
                    if (_row is not null)
                    {
                        while (_runs.Count > 0 && _runs[^1].Text.Trim(' ', '\n').Length == 0)
                        {
                            _runs.RemoveAt(_runs.Count - 1);
                        }
                        if (_runs.Count > 0)
                        {
                            _runs[^1].Text = _runs[^1].Text.TrimEnd(' ', '\n');
                        }
                        if (++_cells <= ImportBuild.MaxCells)
                        {
                            _row.Add([.. _runs]);
                        }
                        else
                        {
                            ImportBuild.AddUnique(loss, $"RTF tables beyond {ImportBuild.MaxCells} cells were not imported.");
                        }
                        _runs.Clear();
                    }
                    break;
                case "li":
                    _indent = number ?? 0;
                    break;
                case "line":
                    Text('\n');
                    break;
                case "tab":
                    Text('\t');
                    break;
                case "row":
                    if (_row is { Count: > 0 } && _cells <= ImportBuild.MaxCells)
                    {
                        _table.Add(new Row { Header = _table.Count == 0 && _rowRuled, Cells = [.. _row.Select(cell => (IList<Run>)cell)] });
                    }
                    _row = null;
                    break;
                case "pard":
                    _outline = -1;
                    _indent = 0;
                    break;
                case "outlinelevel":
                    _outline = number ?? -1;
                    break;
                case "b":
                    _state = _state with { Bold = on };
                    break;
                case "i":
                    _state = _state with { Italic = on };
                    break;
                case "ul" or "uld" or "uldb" or "ulw":
                    _state = _state with { Underline = on };
                    break;
                case "ulnone":
                    _state = _state with { Underline = false };
                    break;
                case "strike":
                    _state = _state with { Strike = on };
                    break;
                case "super":
                    _state = _state with { Sup = true, Sub = false };
                    break;
                case "sub":
                    _state = _state with { Sub = true, Sup = false };
                    break;
                case "nosupersub":
                    _state = _state with { Sup = false, Sub = false };
                    break;
                case "emdash":
                    Text('—');
                    break;
                case "endash":
                    Text('–');
                    break;
                case "lquote":
                    Text('‘');
                    break;
                case "rquote":
                    Text('’');
                    break;
                case "ldblquote":
                    Text('“');
                    break;
                case "rdblquote":
                    Text('”');
                    break;
                case "bullet":
                    Text('•');
                    break;
                case "emspace" or "enspace":
                    Text(' ');
                    break;
            }
            return index;
        }

        private static Encoding? CodePage(int page)
        {
            try
            {
                return page == 1252 ? null : CodePagesEncodingProvider.Instance.GetEncoding(page);
            }
            catch (ArgumentException)
            {
                return null;
            }
        }

        private void FlushBytes()
        {
            if (_pending.Count == 0)
            {
                return;
            }
            var bytes = _pending.ToArray();
            _pending.Clear();
            if (_codePage is null)
            {
                foreach (var value in bytes)
                {
                    Text(Decode(value), counted: false);
                }
                return;
            }
            Text(_codePage.GetString(bytes), counted: false);
        }

        private void Text(char c, bool counted = true) => Text(c.ToString(), counted);

        private void Text(string text, bool counted = true)
        {
            if (counted && _state.UnicodeSkip > 0)
            {
                _state = _state with { UnicodeSkip = _state.UnicodeSkip - 1 };
                return;
            }
            if (_inNote)
            {
                _note.Append(text);
                return;
            }
            if (_inFieldInstruction)
            {
                _field.Append(text);
                return;
            }
            if (_state.Skip || text.Any(character => character < 0x20 && character is not ('\t' or '\n')))
            {
                return;
            }
            var styles = new List<string>(4);
            if (_state.Bold) { styles.Add("bold"); }
            if (_state.Italic) { styles.Add("italic"); }
            if (_state.Underline) { styles.Add("underline"); }
            if (_state.Strike) { styles.Add("strike"); }
            if (_state.Sup) { styles.Add("superscript"); }
            if (_state.Sub) { styles.Add("subscript"); }
            if (_runs.Count > 0 && _runs[^1].Href == _state.Href && string.Join(',', _runs[^1].Styles ?? []) == string.Join(',', styles))
            {
                _runs[^1].Append(text);
                return;
            }
            _runs.Add(new Run { Text = text, Styles = styles.Count == 0 ? null : styles, Href = _state.Href });
        }

        private void FlushTable()
        {
            if (_table.Count == 0)
            {
                return;
            }
            ImportBuild.PadRows(_table, ref _padded);
            _blocks.Add(new Block { Kind = "table", Rows = [.. _table] });
            _table.Clear();
            _lists.Clear();
            _indents.Clear();
        }

        private void EndParagraph(bool keepTable = false)
        {
            if (_row is null && !keepTable)
            {
                FlushTable();
            }
            var indent = _indent;
            var outline = _outline;
            _outline = -1;
            if (_runs.Count == 0 || _runs.All(run => run.Text.Trim().Length == 0))
            {
                _runs.Clear();
                return;
            }
            _runs[0].Text = _runs[0].Text.TrimStart(' ');
            if (_runs[0].Text.Length == 0)
            {
                _runs.RemoveAt(0);
            }
            var heading = outline is >= 0 and <= 5;
            if (heading && _runs.All(run => run.Text.Trim().Length == 0 || run.Has("bold")))
            {
                foreach (var run in _runs.Where(run => run.Has("bold")))
                {
                    run.Styles = run.Styles!.Where(style => style != "bold").ToList() is { Count: > 0 } rest ? rest : null;
                }
            }
            var paragraph = new Block { Kind = heading ? "heading" : "paragraph", Level = heading ? outline + 1 : 0, Runs = [.. _runs] };
            _runs.Clear();
            if (!heading && indent > 0 && ListMarker(paragraph.Runs!) is { } marker)
            {
                AddListItem(paragraph, marker, indent);
                return;
            }
            _lists.Clear();
            _indents.Clear();
            _blocks.Add(paragraph);
        }

        /// <summary>Strips a "•", "–" or "1." prefix followed by a tab from the first run and says what it was, or returns null.</summary>
        private static (bool Ordered, int Start)? ListMarker(IList<Run> runs)
        {
            var text = runs[0].Text;
            var tab = text.IndexOf('\t', StringComparison.Ordinal);
            if (tab is < 1 or > 12)
            {
                return null;
            }
            var prefix = text[..tab];
            (bool Ordered, int Start) marker;
            if (prefix.Length == 1 && "•–—-*◦▪".Contains(prefix[0], StringComparison.Ordinal))
            {
                marker = (false, 0);
            }
            else if (prefix.Length > 1 && prefix[^1] is '.' or ')' && int.TryParse(prefix[..^1], NumberStyles.None, CultureInfo.InvariantCulture, out var number))
            {
                marker = (true, number);
            }
            else
            {
                return null;
            }
            runs[0].Text = text[(tab + 1)..].TrimStart();
            if (runs[0].Text.Length == 0)
            {
                runs.RemoveAt(0);
            }
            return marker;
        }

        /// <summary>Nests list paragraphs by their left indent: a deeper indent opens a list in the last item, a shallower one closes lists.</summary>
        private void AddListItem(Block paragraph, (bool Ordered, int Start) marker, int indent)
        {
            while (_indents.Count > 0 && _indents[^1] > indent)
            {
                _indents.RemoveAt(_indents.Count - 1);
            }
            if (_indents.Count == 0 || _indents[^1] < indent)
            {
                _indents.Add(indent);
            }
            var level = _indents.Count - 1;
            var item = new ListItem { Blocks = [paragraph] };
            if (paragraph.Runs is { Count: > 0 } runs && runs[0].Text is [var glyph and ('☐' or '☒' or '☑'), ..])
            {
                item.Checked = glyph != '☐';
                runs[0].Text = runs[0].Text[1..].TrimStart();
                if (runs[0].Text.Length == 0)
                {
                    runs.RemoveAt(0);
                }
            }
            while (_lists.Count > 0 && _lists[^1].Level > level)
            {
                _lists.RemoveAt(_lists.Count - 1);
            }
            if (_lists.Count > 0 && _lists[^1].Level == level && _lists[^1].Ordered != marker.Ordered)
            {
                _lists.RemoveAt(_lists.Count - 1);
            }
            if (_lists.Count > 0 && _lists[^1].Level == level)
            {
                _lists[^1].List.Items!.Add(item);
                return;
            }
            var list = new Block { Kind = "list", Ordered = marker.Ordered, Start = marker.Ordered && marker.Start > 1 ? marker.Start : 0, Items = [item] };
            if (_lists.Count > 0)
            {
                _lists[^1].List.Items![^1].Blocks.Add(list);
            }
            else
            {
                _blocks.Add(list);
            }
            _lists.Add((list, level, marker.Ordered));
        }
    }
}
