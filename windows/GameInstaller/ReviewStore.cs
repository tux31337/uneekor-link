using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.GameInstaller;

// The single pipe listener is the only writer. Results are immutable denials,
// never install permits. The service directory must be provisioned separately.
internal sealed class ReviewStore(string root, string user)
{
    private sealed record Decision(string Owner, string Scope, Guid Job, string Release,
        string Action, ReviewFiles? Files, string Reason, int CheckedFiles = 0);

    internal async Task<string> Handle(ReviewRequest request, Stream pipe, CancellationTokenSource timeout)
    {
        if (request.Nonce == Guid.Empty || request.Job == Guid.Empty || !ReviewFiles.Digest(request.Scope) ||
            request.Release != GameDayReview.Release || request.Action switch
            {
                "review" => request.Files is not { Valid: true },
                "lookup" or "requirements" => request.Files != null,
                _ => true
            }) throw new InvalidDataException();

        string owner = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(user)));
        var path = Path.Combine(root, request.Job.ToString("N") + ".json");
        if (File.GetAttributes(root).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        if (File.Exists(path))
        {
            if (new FileInfo(path).Length is < 1 or > 2048 ||
                File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
            var saved = JsonSerializer.Deserialize<Decision>(File.ReadAllBytes(path));
            if (saved == null || saved.Owner != owner || saved.Scope != request.Scope ||
                saved.Job != request.Job || saved.Release != request.Release || !GameDayReview.Decision(saved.Reason))
                return "review_missing";
            if (request.Action != "lookup" && (saved.Action != request.Action || saved.Files != request.Files))
                return "package_mismatch";
            return saved.Reason;
        }
        if (request.Action == "lookup") return "review_missing";
        if (Directory.EnumerateFiles(root).Take(1024).Count() >= 1024) throw new IOException();
        string? denial = ReleaseReview.Evaluate(request.Files);
        int checkedFiles = 0;
        if (denial == null && request.Action == "review")
        {
            timeout.CancelAfter(GameDayReview.BodyLimit);
            try { checkedFiles = await PackageReview.Receive(root, request, pipe, timeout.Token); }
            catch (InvalidDataException) { denial = "package_mismatch"; }
            timeout.CancelAfter(2000);
        }
        // No execution permission is issued, even for a fully matched payload.
        timeout.Token.ThrowIfCancellationRequested();
        var decision = new Decision(owner, request.Scope, request.Job, request.Release, request.Action,
            request.Files, denial ?? "installer_unsupported", checkedFiles);
        var temp = path + ".new";
        if (File.Exists(temp)) File.Delete(temp);
        using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(file, decision);
            file.Flush(true);
        }
        File.Move(temp, path);
        return decision.Reason;
    }
}
