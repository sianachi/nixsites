namespace Nix.Workers.Export;

/// <summary>
/// How a converted document is set up: the page, fonts and the optional parts. The defaults are the
/// PDF layout that existed before these options, so a request that names none of them is unchanged.
/// </summary>
public sealed record ExportOptions
{
    private const double PointsPerMm = 72 / 25.4;

    // Named sizes in millimetres; the book trims are inches converted exactly.
    private static readonly Dictionary<string, (double Width, double Height)> Sizes = new(StringComparer.Ordinal)
    {
        ["a3"] = (297, 420),
        ["a4"] = (210, 297),
        ["a5"] = (148, 210),
        ["a6"] = (105, 148),
        ["b4"] = (250, 353),
        ["b5"] = (176, 250),
        ["letter"] = (8.5 * 25.4, 11 * 25.4),
        ["legal"] = (8.5 * 25.4, 14 * 25.4),
        ["tabloid"] = (11 * 25.4, 17 * 25.4),
        ["executive"] = (7.25 * 25.4, 10.5 * 25.4),
        ["statement"] = (5.5 * 25.4, 8.5 * 25.4),
        ["5x8"] = (5 * 25.4, 8 * 25.4),
        ["5.25x8"] = (5.25 * 25.4, 8 * 25.4),
        ["5.5x8.5"] = (5.5 * 25.4, 8.5 * 25.4),
        ["6x9"] = (6 * 25.4, 9 * 25.4),
        ["7x10"] = (7 * 25.4, 10 * 25.4),
        ["8.5x11"] = (8.5 * 25.4, 11 * 25.4),
    };

    /// <summary>A named size, or <c>custom</c> with <see cref="PageWidthMm"/> and <see cref="PageHeightMm"/>.</summary>
    public string PageSize { get; init; } = "a4";

    public double? PageWidthMm { get; init; }

    public double? PageHeightMm { get; init; }

    /// <summary><c>portrait</c> or <c>landscape</c>.</summary>
    public string Orientation { get; init; } = "portrait";

    /// <summary><c>narrow</c>, <c>normal</c>, <c>wide</c> or <c>custom</c> (with <see cref="MarginMm"/>).</summary>
    public string Margins { get; init; } = "normal";

    public double? MarginMm { get; init; }

    /// <summary>A wider inner margin on facing pages, for binding.</summary>
    public bool MirrorMargins { get; init; }

    /// <summary><c>sans</c>, <c>serif</c> or <c>mono</c>.</summary>
    public string Font { get; init; } = "sans";

    public double FontSizePt { get; init; } = 11;

    public double LineHeight { get; init; } = 1.45;

    public bool IncludeTitle { get; init; } = true;

    public bool IncludeProperties { get; init; } = true;

    public bool PageNumbers { get; init; } = true;

    public bool TableOfContents { get; init; }

    public bool StartEachItemOnNewPage { get; init; } = true;

    /// <summary>The first reason the options are not acceptable, or null.</summary>
    public string? Validate()
    {
        if (PageSize == "custom")
        {
            if (PageWidthMm is not (>= 50 and <= 1500) || PageHeightMm is not (>= 50 and <= 1500))
            {
                return "A custom page needs a width and a height between 50 and 1500 mm.";
            }
        }
        else if (!Sizes.ContainsKey(PageSize))
        {
            return "The page size is not one of the supported sizes.";
        }
        if (Orientation is not ("portrait" or "landscape"))
        {
            return "The orientation must be portrait or landscape.";
        }
        if (Margins is not ("narrow" or "normal" or "wide" or "custom"))
        {
            return "The margins must be narrow, normal, wide or custom.";
        }
        if (Margins == "custom" && MarginMm is not (>= 5 and <= 100))
        {
            return "Custom margins must be between 5 and 100 mm.";
        }
        if (Font is not ("sans" or "serif" or "mono"))
        {
            return "The font must be sans, serif or mono.";
        }
        if (!(FontSizePt is >= 8 and <= 16))
        {
            return "The font size must be between 8 and 16 pt.";
        }
        if (!(LineHeight is >= 1.0 and <= 2.0))
        {
            return "The line height must be between 1.0 and 2.0.";
        }
        var (width, height) = PageSizePoints;
        var margin = MarginPoints * (MirrorMargins ? 2.5 : 2);
        return margin >= width - 36 || margin >= height - 36 ? "The margins leave no room for text on this page." : null;
    }

    /// <summary>The page in points after orientation: width, height.</summary>
    public (double Width, double Height) PageSizePoints
    {
        get
        {
            if (PageSize == "custom")
            {
                // A custom page is taken as given; orientation only turns the named sizes.
                return ((PageWidthMm ?? 210) * PointsPerMm, (PageHeightMm ?? 297) * PointsPerMm);
            }
            var (width, height) = Sizes.GetValueOrDefault(PageSize, Sizes["a4"]);
            width *= PointsPerMm;
            height *= PointsPerMm;
            return Orientation == "landscape" ? (height, width) : (width, height);
        }
    }

    /// <summary>The outer margin in points; "normal" is the 50 pt the PDF always used.</summary>
    public double MarginPoints => Margins switch
    {
        "narrow" => 36,
        "wide" => 72,
        "custom" => (MarginMm ?? 17.6) * PointsPerMm,
        _ => 50,
    };
}
