using Nix.Features.Messages;

namespace Nix.Tests.Features.Messages;

public sealed class MessageDiscussionTests
{
    [Fact]
    public void A_person_in_the_app_may_start_a_discussion_between_two_to_five_pets()
    {
        Assert.Null(MessageHandler.DiscussRefusal(true, false, 2));
        Assert.Null(MessageHandler.DiscussRefusal(true, false, MessagePetRunner.MaxDiscussionPets));
    }

    [Theory]
    [InlineData(false, true, 3, "messages.discuss_interactive_only")] // an access token
    [InlineData(false, false, 3, "messages.discuss_interactive_only")] // an external bearer or in-process work
    [InlineData(true, false, 1, "messages.discuss_needs_pets")]
    [InlineData(true, false, 0, "messages.discuss_needs_pets")]
    [InlineData(true, false, 6, "messages.discuss_needs_pets")]
    public void Anything_else_is_refused(bool interactive, bool token, int pets, string code) =>
        Assert.Equal(code, MessageHandler.DiscussRefusal(interactive, token, pets)?.Code);

    [Theory]
    [InlineData(2, 5)]
    [InlineData(5, 11)]
    public void A_discussion_takes_two_rounds_and_a_summary(int pets, int turns) =>
        Assert.Equal(turns, MessagePetRunner.DiscussionTurns(pets));

    [Fact]
    public void A_discussion_always_reaches_the_ordinary_hop_limit()
    {
        // The turns still count as thread turns, so no chained turn starts until a person writes again.
        Assert.True(MessagePetRunner.DiscussionTurns(2) >= MessagePetRunner.HopLimit);
    }
}
