using Nix.Abstractions.Files;
using Nix.Abstractions.Workers;
using Nix.Features.Files.Reads;
using Nix.Features.Files.Uploads;
using Nix.Messaging;

namespace Nix.Features.Files;

internal static class FileServices
{
    internal static void AddFileHandlers(this IServiceCollection services)
    {
        services.AddScoped<FileTextReader>();
        services.AddScoped<ICommandHandler<AuthorizeFileDownload, FileDownloadCapabilityResponse>, AuthorizeFileDownloadHandler>();
        services.AddScoped<ICommandHandler<StartFileUpload, FileUploadRecord>, StartFileUploadHandler>();
        services.AddScoped<ICommandHandler<QueueFileInspection, WorkerJobRecord>, QueueFileInspectionHandler>();
        services.AddScoped<ICommandHandler<CancelFileUpload, bool>, CancelFileUploadHandler>();
    }
}
