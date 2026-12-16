using System.Text.Json;
using System.Text.Json.Serialization;
using Nix.Domain.Primitives;

namespace Nix.Features.Connections;

internal sealed record ConnectorConnection(
    Guid Id, string Provider, string ResourceKind, string ResourceId, IReadOnlyList<string> Actions, Guid Revision);
internal sealed record ConnectorList(bool Enabled, IReadOnlyList<ConnectorConnection> Connections);

internal static class ConnectorErrors
{
    internal static NixError Missing() => new("connector.not_found", "The connection is not available in this workspace.");
}

[JsonSourceGenerationOptions(JsonSerializerDefaults.Web, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(ConnectorList))]
internal sealed partial class ConnectorJsonContext : JsonSerializerContext;
