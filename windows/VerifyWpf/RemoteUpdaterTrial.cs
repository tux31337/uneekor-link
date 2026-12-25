#if LAUNCHER_DOWNLOADS && GAME_UPDATE_TRIAL
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using UneekorLauncher.Link.GameUpdates;

// Only the signed Owner update fixture constructs this adapter. It has no
// command/path argument, shell, manual-update fallback or elevation verb.
internal sealed class RemoteUpdaterTrial(string home)
{
    internal static bool Enabled => Environment.GetEnvironmentVariable("LINK_TEST_REMOTE_UPDATER") == "1";
    internal readonly TrialRegistration Registration = new();
    private RemoteUpdatePair? pending;

    internal void Stage(string release, DownloadCheckpoint receipt, Stream image, Stream data, byte[] manifest)
    {
        pending = null;
        image.Position = 0;
        pending = RemoteUpdatePair.ReadTrial(home, release, receipt, image, data, manifest);
    }

    internal void OnTransaction(string phase)
    {
        if (phase is "recorded" or "restored") pending = null;
        // UpdateTransaction reaches applying only after the final Owner check,
        // rechecking the session, and durably recording the original files.
        if (phase != "applying") return;
        var package = Interlocked.Exchange(ref pending, null) ?? throw new InvalidDataException();
        Registration.EnsureEnabled();
        var exe = Path.Combine(home, "updater", "UneekorGameUpdater.exe");
        using var image = File.Open(exe, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (Convert.ToHexString(SHA256.HashData(image)) != Program.Required("LINK_TEST_UPDATER_SHA256"))
            throw new InvalidDataException();
        using var user = WindowsIdentity.GetCurrent();
        using var process = Process.Start(new ProcessStartInfo(exe) {
            UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe)!,
            CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true
        }) ?? throw new InvalidOperationException();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(34));
        using var stop = timeout.Token.Register(() => {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
            catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
        });
        using (var output = new BinaryWriter(process.StandardInput.BaseStream, Encoding.UTF8))
        {
            output.Write(package.Job.ToByteArray());
            output.Write(Process.GetCurrentProcess().SessionId);
            output.Write(user.User!.Value);
            output.Write(package.Manifest);
            output.Write(package.Data);
        }
        if (!process.WaitForExit(35000) || process.ExitCode != 0 ||
            process.StandardOutput.ReadToEnd().Trim() != package.Job.ToString("D")) throw new InvalidDataException();
        File.AppendAllText(Path.Combine(home, "updater-completed.txt"), package.Job + "\n");
    }
}
#endif
