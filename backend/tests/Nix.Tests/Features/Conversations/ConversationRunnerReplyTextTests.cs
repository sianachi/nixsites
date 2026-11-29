using Nix.Features.Conversations;
using Nix.Features.Pets;

namespace Nix.Tests.Features.Conversations;

public sealed class ConversationRunnerReplyTextTests
{
    [Fact]
    public void Reasoning_drafts_are_never_the_saved_reply()
    {
        PetMessage[] messages = [new("r:draft:answer:1", "assistant", "partial answer"), new("r:draft:reasoning:abc", "assistant", "thinking about it")];
        Assert.Equal("partial answer", ConversationRunner.ReplyText(messages));
    }

    [Fact]
    public void Only_reasoning_or_no_messages_gives_empty_text()
    {
        Assert.Equal("", ConversationRunner.ReplyText([new("r:draft:reasoning:abc", "assistant", "thinking")]));
        Assert.Equal("", ConversationRunner.ReplyText(null));
    }

    [Fact]
    public void A_new_turn_waits_for_its_own_answer_even_with_a_saved_transcript()
    {
        PetMessage[] history = [new("old-user", "user", "Earlier question"), new("old-answer", "assistant", "Earlier reply"), new("current-user", "user", "Current question")];
        Assert.Empty(ConversationRunner.ReplyText(history));
        Assert.Empty(ConversationRunner.ReplyText([.. history, new("r:draft:reasoning:1", "assistant", "Thinking")]));
        Assert.Equal("Current reply", ConversationRunner.ReplyText([.. history, new("current-answer", "assistant", "Current reply")]));
    }
}
