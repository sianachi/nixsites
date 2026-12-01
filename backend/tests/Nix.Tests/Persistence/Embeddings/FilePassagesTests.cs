using System.Text.Json;
using Nix.Persistence.Embeddings;

namespace Nix.Tests.Persistence.Embeddings;

/// <summary>Extracted file text is cut into heading-trailed passages like a note body.</summary>
public sealed class FilePassagesTests
{
    [Fact]
    public void A_markdown_heading_starts_a_passage_and_names_the_ones_under_it()
    {
        var passages = FilePassages.Pack(FilePassages.TextBlocks("Intro line.\n\n# Terms\nPay in thirty days.\n\n## Late fees\nTwo percent.", markdown: true));

        Assert.Equal(["", "Terms", "Terms › Late fees"], passages.Select(passage => passage.Heading));
        Assert.Equal(["Intro line.", "Pay in thirty days.", "Two percent."], passages.Select(passage => passage.Body));
    }

    [Fact]
    public void Plain_text_keeps_hash_lines_as_text()
    {
        var passages = FilePassages.Pack(FilePassages.TextBlocks("# not a heading\nbody", markdown: false));

        Assert.Equal("# not a heading\nbody", Assert.Single(passages).Body);
    }

    [Fact]
    public void Paragraphs_pack_up_to_the_limit_and_a_longer_one_is_sliced()
    {
        var long_ = new string('a', FilePassages.ChunkChars * 2 + 10);
        var passages = FilePassages.Pack(FilePassages.TextBlocks(long_ + "\n\nshort", markdown: false));

        Assert.All(passages, passage => Assert.True(passage.Body.Length <= FilePassages.ChunkChars));
        Assert.Equal([1500, 1500, 16], passages.Select(passage => passage.Body.Length));
    }

    [Fact]
    public void A_render_tree_gives_headings_and_joined_runs()
    {
        using var document = JsonDocument.Parse("""
            {"blocks":[
              {"kind":"heading","level":1,"runs":[{"text":"Contract"}]},
              {"kind":"paragraph","runs":[{"text":"Either party "},{"text":"may leave."}]},
              {"kind":"list","items":[{"blocks":[{"kind":"paragraph","runs":[{"text":"item one"}]}]}]}
            ]}
            """);

        var passage = Assert.Single(FilePassages.Pack(FilePassages.RenderBlocks(document.RootElement)));

        Assert.Equal("Contract", passage.Heading);
        Assert.Contains("Either party may leave.", passage.Body, StringComparison.Ordinal);
        Assert.Contains("item one", passage.Body, StringComparison.Ordinal);
    }

    [Fact]
    public void Empty_text_gives_no_passages() =>
        Assert.Empty(FilePassages.Pack(FilePassages.TextBlocks("  \n\n ", markdown: true)));
}
