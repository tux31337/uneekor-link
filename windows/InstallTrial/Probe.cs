// Two tiny GUI-subsystem fixtures. Neither creates a window or accepts a path.
using System;
using System.IO;
using System.Reflection;
using System.Text;

[assembly: AssemblyProduct("Link 025 Fixture")]
#if FIRST
[assembly: AssemblyFileVersion("1.1.0.0")]
#else
[assembly: AssemblyFileVersion("1.2.0.0")]
#endif

internal static class Probe
{
    private static int Main(string[] args)
    {
#if FIRST
        const string version = "1.1.0";
#else
        const string version = "1.2.0";
#endif
        try
        {
            if (args.Length != 0) return 10;
            string root = AppDomain.CurrentDomain.BaseDirectory;
            // Append independently of the service journal. A second launch must be visible.
            File.AppendAllText(Path.Combine(root, "calls.log"), version + "\n", Encoding.ASCII);
            string payload = File.ReadAllText(Path.Combine(root, "fixture.dat"), Encoding.ASCII);
            if (payload != "Link025|" + version) return 11;
            using (var output = new FileStream(Path.Combine(root, "applied.txt"), FileMode.CreateNew,
                FileAccess.Write, FileShare.None))
            {
                byte[] bytes = Encoding.ASCII.GetBytes(payload);
                output.Write(bytes, 0, bytes.Length);
                output.Flush(true);
            }
            return 0;
        }
        catch (Exception) { return 12; }
    }
}
