using System.Text.Json.Serialization;
using Nix.Features.Properties;
using Nix.Features.Views;

namespace Nix.Serialization;

/// <summary>
/// The structure feature's JSON contract, source-generated.
/// </summary>
/// <remarks>
/// One context per feature; <c>Program</c> chains them onto the serializer's resolver chain.
/// Adding a response type touches a file inside one feature rather than a file every feature
/// shares, which with several goals in flight is the difference between a merge conflict on all of
/// them and none.
/// </remarks>
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(EffectiveSchemaResponse))]
[JsonSerializable(typeof(SetSchemaRequest))]
[JsonSerializable(typeof(StructureChangeRequest))]
[JsonSerializable(typeof(StructureChangeResponse))]
[JsonSerializable(typeof(StructureUndo))]
[JsonSerializable(typeof(SetPropertiesRequest))]
[JsonSerializable(typeof(ContainerViewsResponse))]
[JsonSerializable(typeof(SetViewsRequest))]
[JsonSerializable(typeof(PublicFormLinkResponse))]
[JsonSerializable(typeof(PublicInteractiveFormResponse))]
[JsonSerializable(typeof(SubmitPublicFormRequest))]
[JsonSerializable(typeof(CreateStructuredItemRequest))]
[JsonSerializable(typeof(StructuredItemResponse))]
[JsonSerializable(typeof(AppendViewSetupRequest))]
[JsonSerializable(typeof(ReplaceViewSetupRequest))]
internal sealed partial class StructureJsonContext : JsonSerializerContext;
