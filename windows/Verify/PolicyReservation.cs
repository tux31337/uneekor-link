using System.IO;

internal enum PolicyPoint { Writing, Flushed, Saved }

// The updater holds updater.lock for the entire request. Keep the same file handle
// from the space check to the write, even if directory permissions change mid-request.
internal sealed class PolicyReservation(string path, Action<PolicyPoint>? checkpoint) : IDisposable
{
    internal const int Capacity = 16 * 1024;
    private readonly FileStream stream = new(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
    private bool writing;
    internal byte[] Bytes { get; set; } = [];

    internal void Reserve()
    {
        stream.Write(new byte[Capacity]);
        stream.Flush(true);
        stream.Position = 0;
    }

    internal void SaveTo(string destination)
    {
        KeepForRecovery();
        File.Move(path, destination, overwrite: true);
    }

    internal void KeepForRecovery()
    {
        // Once a write starts, even an incomplete record must survive a failed write or rename.
        writing = true;
        if (checkpoint != null)
        {
            stream.Write(Bytes, 0, Bytes.Length / 2);
            stream.Flush(true);
            checkpoint(PolicyPoint.Writing);
        }
        stream.Write(Bytes.AsSpan((int)stream.Position));
        stream.SetLength(Bytes.Length);
        stream.Flush(true);
        stream.Dispose();
        checkpoint?.Invoke(PolicyPoint.Flushed);
    }

    public void Dispose()
    {
        stream.Dispose();
        if (!writing) File.Delete(path);
    }
}
