using System.IO;
using System.Text.Json;

namespace UneekorLauncher.Link;

// One directory per registered device. Keep acknowledged results to prevent a second execution.
internal sealed class Journal(string directory) : IDisposable
{
    private readonly FileStream lease = File.Open(Path.Combine(directory, "session.lock"),
        FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    private string Pending(Guid id) => Path.Combine(directory, $"{id:D}.pending");
    private string Done(Guid id) => Path.Combine(directory, $"{id:D}.done");
    private static WindowResult Read(string path) =>
        JsonSerializer.Deserialize<WindowResult>(File.ReadAllBytes(path)) ?? throw new InvalidDataException();

    public IEnumerable<(Guid, WindowResult)> Unconfirmed()
    {
        foreach (string path in Directory.EnumerateFiles(directory, "*.pending"))
            yield return (Guid.ParseExact(Path.GetFileNameWithoutExtension(path), "D"), Read(path));
    }

    public WindowResult? Begin(Guid id, bool gameStart = false, bool gameStop = false)
    {
        if (File.Exists(Done(id))) return Read(Done(id));
        if (File.Exists(Pending(id))) return Read(Pending(id));
        // A crash after this write must never cause the window action to run twice.
        Save(id, new("interrupted", game_start: gameStart, game_stop: gameStop));
        return null;
    }

    public void Save(Guid id, WindowResult result)
    {
        string temp = Pending(id) + ".tmp";
        using (var file = File.Create(temp))
        {
            // A new socket can recover the command, never a previous login's entitlements.
            JsonSerializer.Serialize(file, result with { products = null, occupancy = null });
            file.Flush(flushToDisk: true);
        }
        File.Move(temp, Pending(id), overwrite: true);
    }

    public void Acknowledge(Guid id)
    {
        if (File.Exists(Pending(id))) File.Move(Pending(id), Done(id));
    }

    public void Dispose() => lease.Dispose();
}
