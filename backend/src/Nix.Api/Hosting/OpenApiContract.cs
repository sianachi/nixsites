using Nix.Errors;

namespace Nix.Hosting;

internal static class OpenApiContract
{
    internal static void AddNixOpenApi(this IServiceCollection services)
    {
        services.AddOpenApi(options =>
        {
            options.AddDocumentTransformer((document, _, _) =>
            {
                document.Info.Title = "Nix API";
                document.Info.Description =
                    "Contract for the Nix collaborative document workspace. "
                    + "The generated frontend client and its MSW mocks are built from this document.";
                return Task.CompletedTask;
            });

            // The TypeScript generator treats a JsonObject with no declared members as Record<string, never>.
            options.AddSchemaTransformer((schema, context, _) =>
            {
                if (context.JsonTypeInfo.Type == typeof(System.Text.Json.Nodes.JsonObject))
                {
                    // An explicit empty schema allows any JSON value in the property bag.
                    schema.AdditionalPropertiesAllowed = true;
                    schema.AdditionalProperties = new Microsoft.OpenApi.OpenApiSchema();
                }

                return Task.CompletedTask;
            });

            options.AddSchemaTransformer((schema, context, _) =>
            {
                if ((context.JsonTypeInfo.Type == typeof(Nix.Features.Workspaces.CreateWorkspaceInvitationRequest)
                     || context.JsonTypeInfo.Type == typeof(Nix.Features.Workspaces.ChangeWorkspaceMemberRoleRequest))
                    && schema.Properties?.TryGetValue("role", out var role) == true
                    && role is Microsoft.OpenApi.OpenApiSchema roleSchema)
                {
                    roleSchema.Enum = new List<System.Text.Json.Nodes.JsonNode>
                    {
                        System.Text.Json.Nodes.JsonValue.Create("owner"),
                        System.Text.Json.Nodes.JsonValue.Create("editor"),
                        System.Text.Json.Nodes.JsonValue.Create("commenter"),
                        System.Text.Json.Nodes.JsonValue.Create("viewer"),
                    };
                }

                return Task.CompletedTask;
            });

            // This transformer is stateless and has no dependencies.
            options.AddSchemaTransformer(new ProblemDetailsSchemaTransformer());
        });
    }
}
