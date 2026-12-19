using System.Security.Cryptography.X509Certificates;
using Microsoft.AspNetCore.Server.Kestrel.Https;

namespace Nix.Hosting;

/// <summary>A supplied server certificate and its intermediate issuers, held for the lifetime of the listener.</summary>
public sealed class WebCertificate : IDisposable
{
    private readonly X509Certificate2Collection _bundle;

    /// <summary>Loads the operator's PKCS#12 bundle, including issuers unavailable to offline clients.</summary>
    public WebCertificate(string path, string? password)
    {
        _bundle = X509CertificateLoader.LoadPkcs12CollectionFromFile(path, password);
    }

    /// <summary>Provides Kestrel with the leaf and the additional certificates for the handshake.</summary>
    public void Configure(HttpsConnectionAdapterOptions tls)
    {
        ArgumentNullException.ThrowIfNull(tls);
        var leaf = _bundle.SingleOrDefault(certificate => certificate.HasPrivateKey)
            ?? throw new InvalidOperationException("The HTTPS certificate bundle must contain a private key.");
        tls.ServerCertificate = leaf;
        tls.ServerCertificateChain = new X509Certificate2Collection(_bundle);
        tls.ServerCertificateChain.Remove(leaf);
    }

    /// <inheritdoc />
    public void Dispose()
    {
        foreach (var certificate in _bundle)
        {
            certificate.Dispose();
        }
    }
}
