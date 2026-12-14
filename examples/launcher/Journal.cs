using System.Text.Json;
using System.Text.Json.Serialization;

namespace Uneekor.Link;

public sealed record WindowResult(string kind,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? observed_at_ms = null);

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

    public WindowResult? Begin(Guid id)
    {
        if (File.Exists(Done(id))) return Read(Done(id));
        if (File.Exists(Pending(id))) return Read(Pending(id));
        // A crash after this write must never cause the window action to run twice.
        Save(id, new("interrupted"));
        return null;
    }

    public void Save(Guid id, WindowResult result)
    {
        string temp = Pending(id) + ".tmp";
        using (var file = File.Create(temp))
        {
            JsonSerializer.Serialize(file, result);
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
