using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;

namespace UneekorLauncher.Link;

internal static class PcCredential
{
    internal const string Active = "pc.dpapi";
    internal const string Pending = "pc.pending.dpapi";

    internal static byte[] Scope(Uri origin) =>
        SHA256.HashData(Encoding.UTF8.GetBytes("shared-pc\n" + origin.AbsoluteUri));

    internal static string Read(string path, byte[] scope)
    {
        var value = ProtectedData.Unprotect(File.ReadAllBytes(path), scope, DataProtectionScope.CurrentUser);
        try
        {
            var secret = Encoding.UTF8.GetString(value);
            if (secret.Length != 64 || !secret.All(char.IsAsciiHexDigitLower)) throw new InvalidDataException();
            return secret;
        }
        finally { CryptographicOperations.ZeroMemory(value); }
    }

    internal static void Save(string path, byte[] scope, string secret)
    {
        var encrypted = ProtectedData.Protect(Encoding.UTF8.GetBytes(secret), scope, DataProtectionScope.CurrentUser);
        var temp = Path.Combine(Path.GetDirectoryName(path)!, Path.GetRandomFileName());
        try
        {
            using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                file.Write(encrypted);
                file.Flush(true);
            }
            File.Move(temp, path);
        }
        finally { File.Delete(temp); }
    }

    internal static void CreatePending(string folder, Uri origin)
    {
        if (File.Exists(Path.Combine(folder, Active))) throw new InvalidDataException();
        Save(Path.Combine(folder, Pending), Scope(origin),
            Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant());
    }
}

// The same key survives a crash after server confirmation. The next authenticated
// status read finishes the rename before starting the command connection.
internal sealed class SetupAuthorization(HttpMessageHandler inner, string folder, bool pending) : DelegatingHandler(inner)
{
    private volatile bool awaitingOwner = pending;
    private readonly object gate = new();

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
    {
        if (awaitingOwner && request.Headers.Authorization is { } auth)
            request.Headers.Authorization = new("LinkSetup", auth.Parameter);
        return base.SendAsync(request, stop);
    }

    internal void Confirm()
    {
        lock (gate)
        {
            if (!awaitingOwner) return;
            File.Move(Path.Combine(folder, PcCredential.Pending), Path.Combine(folder, PcCredential.Active));
            awaitingOwner = false;
        }
    }
}
