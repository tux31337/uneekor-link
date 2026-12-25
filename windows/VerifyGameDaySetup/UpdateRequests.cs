using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace Link025.Approval;

// This listener runs under the ordinary caller, outside the elevated registrar.
// Only the job UUID crosses this pipe. The scheduled action is always the same
// embedded probe and takes no paths, package bytes or arguments from a client.
internal sealed class UpdateRequests : IDisposable
{
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint processId);

    private readonly NamedPipeServerStream pipe;
    private readonly Stopwatch elapsed = Stopwatch.StartNew();
    private readonly string digest;
    private Guid current;

    internal UpdateRequests(string name, SecurityIdentifier user)
    {
        digest = Environment.GetEnvironmentVariable("LINK_TEST_UPDATER_SHA256");
        Program.Require(digest?.Length == 64, "Expected a fixed trial executable");
        var acl = new PipeSecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new PipeAccessRule(user, PipeAccessRights.FullControl, AccessControlType.Allow));
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null),
            PipeAccessRights.FullControl, AccessControlType.Deny));
        pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous, 4096, 4096, acl);
        Console.WriteLine("Listening " + name);
        Console.Out.Flush();
    }

    internal void Receive()
    {
        Program.Require(pipe.WaitForConnectionAsync().Wait(TimeSpan.FromSeconds(32)) &&
            elapsed.Elapsed.TotalSeconds < 55, "No updater request within the temporary task window");
        Program.Require(GetNamedPipeClientProcessId(pipe.SafePipeHandle, out uint pid), "Missing client process");
        using var peer = Process.GetProcessById(checked((int)pid));
        using var self = Process.GetCurrentProcess();
        Program.Require(peer.SessionId == self.SessionId, "Wrong launcher session");
        string file = peer.MainModule.FileName;
        Program.Require(Path.GetFileName(file) == "UneekorGameUpdater.exe", "Unexpected updater name");
        using var image = File.Open(file, FileMode.Open, FileAccess.Read, FileShare.Read);
        using var sha = SHA256.Create();
        Program.Require(BitConverter.ToString(sha.ComputeHash(image)).Replace("-", "") == digest,
            "Unexpected updater build");
        var bytes = new byte[16];
        for (int offset = 0; offset < bytes.Length;)
        {
            var read = pipe.ReadAsync(bytes, offset, bytes.Length - offset);
            Program.Require(read.Wait(3000) && read.Result > 0, "Missing updater job");
            offset += read.Result;
        }
        var next = new Guid(bytes);
        Program.Require(next != Guid.Empty && next != current && !peer.HasExited, "Stale updater request");
        current = next;
    }

    internal void Reply(Guid instance)
    {
        Console.WriteLine($"Job {current:D} instance {instance:D}");
        Console.Out.Flush();
        var bytes = current.ToByteArray();
        Program.Require(pipe.WriteAsync(bytes, 0, bytes.Length).Wait(3000), "Updater exit");
        var ack = new byte[1];
        var read = pipe.ReadAsync(ack, 0, 1);
        Program.Require(read.Wait(3000) && read.Result == 1 && ack[0] == 1, "Updater did not receive result");
        pipe.Disconnect();
    }

    public void Dispose() => pipe.Dispose();
}
