#pragma warning disable CA2025 // Justification: a scripted response is handed to the client, which disposes it after reading.
#pragma warning disable CA2000 // Justification: handlers and scripted clients live for one test; the scripted core is disposed by its using.
#pragma warning disable CA1861 // Justification: inline arrays are scripted responses built once per test.
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Nix.Workers;
using Nix.Workers.Import;

namespace Nix.Tests.Workers;

/// <summary>The document import jobs against a scripted Core, Collab and object store (ports of the Go handler tests).</summary>
public sealed class ImportHandlerTests
{
    private static readonly Guid ImportId = Guid.Parse("11111111-1111-4111-8111-111111111111");
    private static readonly Guid WorkspaceId = Guid.Parse("22222222-2222-4222-8222-222222222222");
    private static readonly Guid RootTarget = Guid.Parse("77777777-7777-4777-8777-777777777777");
    private static readonly Guid ChildTarget = Guid.Parse("88888888-8888-4888-8888-888888888888");
    private static readonly DateTimeOffset Later = DateTimeOffset.UtcNow.AddMinutes(1);
    private static readonly string Payload = JsonSerializer.Serialize(new { importId = ImportId });

    [Fact]
    public async Task Document_preview_downloads_parses_and_publishes_only_the_plan()
    {
        var source = Encoding.UTF8.GetBytes("one\r\ntwo");
        byte[]? plan = null;
        JsonElement completed = default;
        using var core = new ScriptedCore((request, body) =>
        {
            var path = request.RequestUri!.AbsolutePath;
            HttpResponseMessage? response = path switch
            {
                var p when p == $"/internal/worker-executions/imports/{ImportId:D}/preview" => ScriptedCore.Json(new { importId = ImportId, format = "txt", title = "Imported", fileName = "notes.txt", declaredMediaType = "text/plain", declaredByteLength = source.Length, sourceUrl = "http://objects/source", sourceDeleteUrl = "http://objects/source", planUploadUrl = "http://objects/plan", planDeleteUrl = "http://objects/plan", capabilityExpiresAt = Later }),
                "/source" => ScriptedCore.Bytes(source),
                "/plan" => Capture(out plan, body),
                var p when p == $"/internal/worker-executions/imports/{ImportId:D}/preview/complete" => CaptureJson(out completed, body),
                _ => null,
            };
            return Task.FromResult(response);
        });
        var handler = new DocumentImportHandler(core.Core(), core.Objects(), core.Collab(), Options.Create(new WorkerOptions()));

        var result = await handler.HandleAsync(ScriptedCore.Execution("import.preview.txt", Payload), TestContext.Current.CancellationToken);

        using var document = JsonDocument.Parse(result!);
        Assert.Equal(2, document.RootElement.GetProperty("items").GetInt32());
        Assert.NotNull(plan);
        Assert.Equal(plan.Length, completed.GetProperty("planByteLength").GetInt64());
        Assert.Equal(2, completed.GetProperty("itemCount").GetInt32());
        var decoded = ImportPlanner.Decode(plan, completed.GetProperty("planSha256").GetString()!, ImportFixtures.Limits);
        Assert.Equal("one\ntwo", decoded.Items[0].Body!.Text);
        Assert.Equal("source", decoded.Items[1].File!.SourceKind);
    }

    [Fact]
    public async Task Document_commit_revalidates_stages_writes_bodies_and_finalizes()
    {
        var source = Encoding.UTF8.GetBytes("durable text");
        var sourceDigest = Convert.ToHexStringLower(SHA256.HashData(source));
        var plan = await ImportPlanner.ParseAsync(ImportFixtures.Source("notes.txt", "txt", source) with { Title = "Imported", FileName = "notes.txt", MediaType = "text/plain" }, ImportFixtures.Limits, TestContext.Current.CancellationToken);
        var (planBody, planDigest) = ImportPlanner.Encode(plan, 16 << 20);
        var fileSourceId = plan.Items.Single(item => item.File is not null).SourceId;
        JsonElement staged = default;
        JsonElement bodies = default;
        byte[]? published = null;
        var objectCompleted = false;
        var finalized = false;
        using var core = new ScriptedCore((request, body) =>
        {
            var path = request.RequestUri!.AbsolutePath;
            var prefix = $"/internal/worker-executions/imports/{ImportId:D}";
            HttpResponseMessage? response = null;
            if (path == prefix + "/commit")
            {
                response = ScriptedCore.Json(new { importId = ImportId, format = "txt", title = "Imported", fileName = "notes.txt", declaredMediaType = "text/plain", declaredByteLength = source.Length, planSha256 = planDigest, planByteLength = planBody.Length, sourceSha256 = sourceDigest, sourceUrl = "http://objects/source", sourceDeleteUrl = "http://objects/source", planUrl = "http://objects/plan", planDeleteUrl = "http://objects/plan", capabilityExpiresAt = Later });
            }
            else if (path == "/source")
            {
                response = ScriptedCore.Bytes(source);
            }
            else if (path == "/plan")
            {
                response = ScriptedCore.Bytes(planBody);
            }
            else if (path == "/source-version" && request.Method == HttpMethod.Put)
            {
                Assert.Equal("*", request.Headers.GetValues("If-None-Match").Single());
                Assert.Equal(Convert.ToBase64String(SHA256.HashData(source)), request.Headers.GetValues("X-Amz-Checksum-Sha256").Single());
                published = body;
                response = ScriptedCore.Status(HttpStatusCode.NoContent);
            }
            else if (path == prefix + "/stage")
            {
                staged = JsonElement.Parse(body);
                response = ScriptedCore.Json(new { importId = ImportId, rootItemId = RootTarget, items = new[] { new { sourceId = plan.Items[0].SourceId, targetItemId = RootTarget, itemType = "note", bodyRequired = true, objectReady = true }, new { sourceId = fileSourceId, targetItemId = ChildTarget, itemType = "file", bodyRequired = false, objectReady = false } }, fileTransfers = Array.Empty<object>() });
            }
            else if (path == prefix + "/objects/capability")
            {
                Assert.Contains("sourceId=" + fileSourceId, request.RequestUri.Query, StringComparison.Ordinal);
                response = ScriptedCore.Json(new { sourceId = fileSourceId, url = "http://objects/source-version", uploadUrl = "http://objects/source-version", deleteUrl = "http://objects/source-version", capabilityExpiresAt = Later });
            }
            else if (path == prefix + "/objects/complete")
            {
                objectCompleted = true;
                response = ScriptedCore.Status(HttpStatusCode.NoContent);
            }
            else if (path == $"/internal/imports/{ImportId:D}/bodies")
            {
                bodies = JsonElement.Parse(body);
                response = ScriptedCore.Json(new { written = 1 });
            }
            else if (path == prefix + "/finalize")
            {
                finalized = true;
                response = ScriptedCore.Json(new { id = ImportId, workspaceId = WorkspaceId, uploadId = Guid.NewGuid(), parentId = (Guid?)null, format = "txt", title = "Imported", status = "completed", previewOperationId = (Guid?)null, commitOperationId = (Guid?)null, itemCount = 2, assetCount = 0, loss = (object?)null, omissions = (object?)null, rootItemId = RootTarget, failureCode = (string?)null, expiresAt = Later, completedAt = Later });
            }
            return Task.FromResult(response);
        });
        var handler = new DocumentImportHandler(core.Core(), core.Objects(), core.Collab(), Options.Create(new WorkerOptions()));

        var result = await handler.HandleAsync(ScriptedCore.Execution("import.commit", Payload), TestContext.Current.CancellationToken);

        using var document = JsonDocument.Parse(result!);
        Assert.Equal(RootTarget, document.RootElement.GetProperty("rootItemId").GetGuid());
        Assert.True(finalized);
        Assert.True(objectCompleted);
        Assert.Equal(source, published);
        Assert.Equal(2, staged.GetProperty("items").GetArrayLength());
        Assert.True(staged.GetProperty("items")[0].GetProperty("bodyRequired").GetBoolean());
        var write = Assert.Single(bodies.GetProperty("writes").EnumerateArray());
        Assert.Equal("durable text", write.GetProperty("body").GetProperty("text").GetString());
    }

    private static HttpResponseMessage Capture(out byte[] target, byte[] body)
    {
        target = body;
        return ScriptedCore.Status(HttpStatusCode.NoContent);
    }

    private static HttpResponseMessage CaptureJson(out JsonElement target, byte[] body)
    {
        target = JsonElement.Parse(body);
        return ScriptedCore.Status(HttpStatusCode.NoContent);
    }
}
