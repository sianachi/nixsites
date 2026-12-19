using Microsoft.AspNetCore.DataProtection;
using Nix.Hosting;

namespace Nix.Persistence.ObjectStorage;

/// <summary>Registers private object capability signing and the optional filesystem transport.</summary>
public static class ObjectStorageServiceCollectionExtensions
{
    /// <summary>An unconfigured host can still generate the API contract. Installers explicitly select a provider.</summary>
    public static IServiceCollection AddNixObjectStorage(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);
        var section = configuration.GetSection(ObjectStorageOptions.SectionName);
        var options = new ObjectStorageOptions();
        section.Bind(options);
        var provider = section["Provider"] ?? configuration["NIX_STORAGE_PROVIDER"];
        if (provider == "local")
        {
            if (options.Endpoint is not null || !string.IsNullOrEmpty(options.SecretKey) || !string.IsNullOrEmpty(options.AccessKey))
            {
                throw new InvalidOperationException("Remove S3 settings before switching to verified local storage.");
            }
            if (options.CapabilitySeconds is < 1 or > 900)
            {
                throw new InvalidOperationException("The capability lifetime must be between 1 and 900 seconds.");
            }
            options.PublicOrigin = WebListener.Origin(configuration["Nix:Bff:PublicOrigin"]);
            services.AddSingleton(sp =>
            {
                options.Local = new LocalObjectStore(configuration, options.PublicOrigin,
                    sp.GetRequiredService<IDataProtectionProvider>(), sp.GetRequiredService<TimeProvider>());
                return options;
            });
            services.AddHostedService(sp => new LocalStagingCleanup(sp.GetRequiredService<ObjectStorageOptions>(),
                sp.GetRequiredService<TimeProvider>(), sp.GetRequiredService<ILogger<LocalStagingCleanup>>()));
            services.AddSingleton(sp => new LocalTransferEndpoint(sp.GetRequiredService<ObjectStorageOptions>().Local!));
        }
        else
        {
            if (provider is not (null or "" or "s3") || (provider == "s3" && options.Endpoint is null))
            {
                throw new InvalidOperationException("Select local storage or configure an S3 endpoint.");
            }
            S3Presigner.Validate(options);
            services.AddSingleton(options);
        }
        services.AddSingleton<ObjectCapabilitySigner>();
        return services;
    }

    internal static void UseLocalObjectTransfers(this WebApplication app)
    {
        if (app.Services.GetService<LocalTransferEndpoint>() is { } handler)
        {
            app.Use(async (context, next) =>
            {
                if (context.Request.Path == LocalObjectStore.Route)
                {
                    await handler.HandleAsync(context).ConfigureAwait(false);
                    return;
                }
                await next(context).ConfigureAwait(false);
            });
        }
    }

    internal static HttpMessageHandler TransferHandler(ObjectStorageOptions options)
    {
        var transport = new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            CheckCertificateRevocationList = true,
            AutomaticDecompression = System.Net.DecompressionMethods.None,
        };
        return options.Local is { } local ? new LocalTransferHandler(local, transport) : transport;
    }

    // Workers can use the public capability even without hairpin DNS or a trusted private TLS certificate.
    // Only the exact signed-transfer path can ever be forwarded to the service listener.
    private sealed class LocalTransferHandler(LocalObjectStore store, HttpMessageHandler transport) : DelegatingHandler(transport)
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.RequestUri is { } url && url.AbsolutePath == LocalObjectStore.Route
                && url.GetLeftPart(UriPartial.Authority) == store.Origin.GetLeftPart(UriPartial.Authority))
            {
                request.RequestUri = new Uri(store.Loopback, url.PathAndQuery);
            }
            return base.SendAsync(request, cancellationToken);
        }
    }
}
