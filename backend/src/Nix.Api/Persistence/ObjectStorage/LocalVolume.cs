namespace Nix.Persistence.ObjectStorage;

/// <summary>One single-writer volume. Only the installer can initialize or replace its identity.</summary>
internal sealed class LocalVolume
{
    private readonly string _root;
    private readonly string _marker;
    private readonly string _identity;
    private readonly string _objects;
    private readonly string _staging;
    private readonly DriveInfo _drive;
    private readonly Lock _publication = new();

    internal LocalVolume(string path, string identity, string webRoot)
    {
        if (!Path.IsPathFullyQualified(path))
        {
            throw new InvalidOperationException("Local storage needs an absolute volume path.");
        }
        RejectLink(Path.TrimEndingDirectorySeparator(path));
        _root = PhysicalDirectory(path);
        RequireSeparateDirectories(_root, webRoot);
        _identity = identity;
        _marker = Path.Join(_root, ".nix-store");
        _objects = Path.Join(_root, "objects");
        _staging = Path.Join(_root, ".staging");
        CheckIdentity();
        CheckDirectory(_objects, create: true);
        CheckDirectory(_staging, create: true);
        _drive = new DriveInfo(_root);
        if (!HasSpace(0))
        {
            throw new InvalidOperationException("The local storage volume has insufficient free space.");
        }
        using var probe = new FileStream(NewStagingPath(), FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
    }

    internal static void RequireSeparateDirectories(string first, string second)
    {
        var a = PhysicalDirectory(first) + Path.DirectorySeparatorChar;
        var b = PhysicalDirectory(second) + Path.DirectorySeparatorChar;
        if (a.StartsWith(b, StringComparison.OrdinalIgnoreCase) || b.StartsWith(a, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Private storage, publication storage and the web root must be separate.");
        }
    }

    // A parent can itself be a link (for instance /opt/nix/current on bare Linux).
    // Pin the resolved location before comparing roots or constructing any object paths.
    private static string PhysicalDirectory(string path)
    {
        var full = Path.GetFullPath(path);
        var current = Path.GetPathRoot(full)!;
        foreach (var part in full[current.Length..].Split(Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
        {
            var directory = new DirectoryInfo(Path.Join(current, part));
            current = directory.LinkTarget is null ? directory.FullName : directory.ResolveLinkTarget(true)!.FullName;
        }
        return Path.TrimEndingDirectorySeparator(current);
    }

    internal FileStream AcquireWriter()
    {
        var lease = Path.Join(_root, ".nix-writer");
        RejectLink(lease);
        return new FileStream(lease, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    }

    // File.Move's existence check and rename are separate on some filesystems. Serialize
    // only the final directory operation, never streaming or digest verification.
    internal bool Publish(string temporary, string key, bool immutable)
    {
        var path = Resolve(key, create: false);
        lock (_publication)
        {
            if (immutable && File.Exists(path))
            {
                return false;
            }
            File.Move(temporary, path, overwrite: !immutable);
            return true;
        }
    }

    internal bool HasSpace(long length) => length <= _drive.AvailableFreeSpace - 1024 * 1024;

    private void CheckIdentity()
    {
        CheckDirectory(_root, create: false, required: true);
        RejectLink(_marker);
        if (!File.Exists(_marker))
        {
            throw new IOException("The local storage identity is missing.");
        }
        if (new FileInfo(_marker).Length > 100 || File.ReadAllText(_marker).Trim() != _identity)
        {
            throw new IOException("Unexpected local storage volume. Restore the original volume and storage ID.");
        }
    }

    // ObjectStorageKeys uses only API-generated identifiers and validated publication segments.
    internal static void ValidateKey(string key)
    {
        if (key.Length is 0 or > 1024 || key.Split('/').Any(segment => segment.Length is 0 or > 255
            || segment is "." or ".." || segment.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.' or '~'))))
        {
            throw new ArgumentException("The local object key is unsafe.", nameof(key));
        }
    }

    internal string Resolve(string key, bool create)
    {
        ValidateKey(key);
        CheckIdentity();
        CheckDirectory(_objects, create: false, required: true);
        var parts = key.Split('/');
        var directory = _objects;
        for (var i = 0; i < parts.Length - 1; i++)
        {
            directory = Path.Join(directory, parts[i]);
            CheckDirectory(directory, create);
        }
        var path = Path.Join(directory, parts[^1]);
        RejectLink(path);
        return path;
    }

    private static void CheckDirectory(string path, bool create, bool required = false)
    {
        RejectLink(path);
        if (create)
        {
            Directory.CreateDirectory(path);
        }
        if (!Directory.Exists(path))
        {
            if (required)
            {
                throw new IOException("The required storage directory is missing.");
            }
            throw new DirectoryNotFoundException("A local object directory is missing.");
        }
    }

    private static void RejectLink(string path)
    {
        if (new FileInfo(path).LinkTarget is not null)
        {
            throw new UnauthorizedAccessException("Local storage does not follow symbolic links.");
        }
    }

    internal string NewStagingPath()
    {
        CheckDirectory(_staging, create: false, required: true);
        return Path.Join(_staging, $"{Guid.NewGuid():N}.part");
    }

    internal void Scavenge(DateTime cutoff)
    {
        CheckIdentity();
        CheckDirectory(_staging, create: false, required: true);
        foreach (var path in Directory.EnumerateFiles(_staging, "*.part"))
        {
            if (Guid.TryParseExact(Path.GetFileNameWithoutExtension(path), "N", out _) && File.GetLastWriteTimeUtc(path) < cutoff)
            {
                File.Delete(path);
            }
        }
    }
}
