using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Nix.Authentication;
using Nix.Errors;
using Nix.Features.BrowserAuth;
using Nix.Features.Conversations;
using Nix.Features.Notifications;
using Nix.Features.PetPeers;
using Nix.Features.Pets;
using Nix.Features.PublicLinks.Notes;
using Nix.Features.Views;
using Nix.Http;
using Nix.Persistence.ObjectStorage;

namespace Nix.Hosting;

internal static class ApiServices
{
    internal static void AddApiServices(this WebApplicationBuilder builder)
    {
        // Inject the clock so tests can control expiry and scheduling.
        builder.Services.AddSingleton(TimeProvider.System);

        // At shutdown, jobs still running after the grace period follow their lease restart rules.
        builder.Services.Configure<HostOptions>(static options => options.ShutdownTimeout = TimeSpan.FromSeconds(90));
        builder.Services.AddSingleton<Nix.Features.Health.ServiceVersions>();
        builder.Services.AddSingleton<PublicFormTokenService>();
        builder.Services.AddNixObjectStorage(builder.Configuration);

        // Token validation and exchange can resolve the signing service even on the contract host.
        builder.Services.AddSingleton<SelfIssuedTokenService>();

        // Interactive OIDC keeps provider tokens behind the BFF's opaque browser session.
        builder.Services.Configure<BrowserAuthOptions>(
            builder.Configuration.GetSection(BrowserAuthOptions.SectionName));

        // A configured OIDC authority supplies the default mode unless the operator overrides it.
        builder.Services.AddOptions<LocalAuthOptions>()
            .Bind(builder.Configuration.GetSection(LocalAuthOptions.SectionName))
            .ValidateOnStart();
        builder.Services.AddSingleton<Microsoft.Extensions.Options.IValidateOptions<LocalAuthOptions>, LocalAuthOptionsValidator>();
        builder.Services.AddSingleton<AuthSettings>();
        builder.Services.AddSingleton<PasswordHasher>();
        var dataProtection = builder.Services.AddDataProtection().SetApplicationName("Nix");
        var dataProtectionKeysPath = builder.Configuration["Nix:Bff:DataProtectionKeysPath"];
        if (!string.IsNullOrWhiteSpace(dataProtectionKeysPath))
        {
            dataProtection.PersistKeysToFileSystem(new DirectoryInfo(dataProtectionKeysPath));
        }

        builder.Services
            .AddHttpClient(BrowserAuthOptions.HttpClientName, static client =>
            {
                client.Timeout = Timeout.InfiniteTimeSpan;
                client.DefaultRequestHeaders.Accept.ParseAdd("application/json");
            })
            .ConfigurePrimaryHttpMessageHandler(static () => new HttpClientHandler
            {
                AllowAutoRedirect = false,
                AutomaticDecompression = System.Net.DecompressionMethods.None,
            });
        builder.Services.AddSingleton<OidcMetadataClient>();

        builder.Services.AddSingleton<NotificationWatchGate>();
        builder.Services.AddSingleton<Nix.Features.Comments.CommentWatchGate>();  // Shares the notification watch budget.
        builder.Services.AddSingleton<Nix.Features.Pets.PetInlineLimiter>();
        // Both send the internal secret in a header, which a redirect would carry to another host.
        builder.Services.AddHttpClient<ConversationBodyReader>()
            .ConfigurePrimaryHttpMessageHandler(static () => new HttpClientHandler { AllowAutoRedirect = false });
        builder.Services.AddHttpClient<Nix.Abstractions.IPublicNoteReader, PublicNoteReader>()
            .ConfigurePrimaryHttpMessageHandler(static () => new HttpClientHandler { AllowAutoRedirect = false });
        builder.Services.AddHttpClient<PetWorkerClient>(client => client.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(static () => new HttpClientHandler { AllowAutoRedirect = false });

        // UserInfo has a separate response bound. Forbid redirects to keep the bearer token on its origin.
        builder.Services
            .AddHttpClient<Nix.Abstractions.IUserInfoClient, UserInfoClient>(client =>
                client.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(static () => new HttpClientHandler
            {
                AllowAutoRedirect = false,
                AutomaticDecompression = System.Net.DecompressionMethods.None,
            });
    }

    internal static void ConfigureApiHttp(this WebApplicationBuilder builder)
    {
        // Framework failures and endpoint failures share the same RFC 9457 code extension.
        builder.Services.AddProblemDetails(options =>
            options.CustomizeProblemDetails = context =>
                ApiProblem.Enrich(context.ProblemDetails, context.HttpContext));

        // Routes with larger payloads override the default through WithRequestBodyLimit.
        builder.WebHost.ConfigureKestrel(static options =>
            options.Limits.MaxRequestBodySize = 256 * 1024);

        // Preserve Kestrel's 413 so ApiProblem.Enrich can report request.body_too_large.
        builder.Services.Configure<ExceptionHandlerOptions>(static options =>
            options.StatusCodeSelector = static exception =>
                exception is BadHttpRequestException badRequest
                    ? badRequest.StatusCode
                    : StatusCodes.Status500InternalServerError);

        // TrustedProxies limits which peers can supply the client address on the forwarded path.
        builder.Services.Configure<ForwardedHeadersOptions>(options =>
            TrustedProxies.Configure(options, builder.Configuration));
    }

    internal static void AddSessionServices(this IServiceCollection services)
    {
        // The validator resolves issuers through the request's own connection.
        services.AddScoped(static provider => new NixTokenValidator(
            provider.GetRequiredService<Nix.Abstractions.IIdentityDirectory>(),
            provider.GetRequiredService<SelfIssuedTokenService>())
        {
            SelfIssuedOnly = provider.GetRequiredService<AuthSettings>().IsLocal,
        });
        services.AddScoped<BrowserAuthCoordinator>();
        services.AddScoped<CliLoginCoordinator>();
        services.AddScoped<BrowserAccess>();
        services.AddPetPeers();
        services.AddSingleton<Nix.Features.OAuth.OAuthClients>();
        services.AddScoped<Nix.Features.OAuth.OAuthConsentGuard>();
        Nix.Features.LocalAuth.LocalAuthServiceCollectionExtensions.AddLocalAuth(services);
    }
}
