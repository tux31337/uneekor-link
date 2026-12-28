using Microsoft.Win32.SafeHandles;
using System;
using System.Buffers.Binary;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link;

internal sealed record SettingsRequest(Guid View, string Operation, string? Name = null, Guid? Login = null);
internal sealed record SettingsReply(string State, string Name, bool Online, string? Owner = null,
    string? Applicant = null, string? Qr = null, long? Expires = null, string? Management = null,
    string? GameControl = null, string? MemberManagement = null,
    string? MemberDownload = null, string? MemberInstall = null, string? MemberExit = null);
internal sealed record WindowRequest(LinkAction Action, long Deadline, bool Sample, Guid? Instance = null,
    SoftwareRequest? Software = null, bool WatchSoftware = false, long ObserveBy = 0,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    JsonElement? Download = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    Guid? ManagementDevice = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    JsonElement? Management = null);

// Two one-request pipes. Server and client both check the peer before exchanging any data.
internal sealed record AgentPipe(string Agent, string Launcher)
{
#if LINK_GAME_SERVICE && !LINK_INSTALLED_AGENT
    internal static readonly string Config = GameAgent.Config;
    internal static bool Enabled => true;
    internal static AgentPipe Load() => new(GameAgent.Agent, GameAgent.Launcher);
#elif LINK_INTERNAL_DEMO
    // Only a pipe namespace. No mutable agent.json is read from this path.
    internal static readonly string Config = Path.Combine(DemoLayout.Profile, "agent.json");
    internal static bool Enabled => ViewSetupConsent.Enabled;
    internal static AgentPipe Load() => Enabled ? new(DemoLayout.Agent, DemoLayout.Launcher)
        : throw new UnauthorizedAccessException();
#else
    internal static readonly string Config = Path.GetFullPath(
        Environment.GetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG") ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Uneekor", "LinkAgent", "agent.json"));

    internal static bool Enabled => File.Exists(Config) ||
        Environment.GetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG") != null;

    internal static AgentPipe Load()
    {
        var result = JsonSerializer.Deserialize<AgentPipe>(File.ReadAllBytes(Config)) ?? throw new InvalidDataException();
        foreach (string path in new[] { result.Agent, result.Launcher })
            if (!Path.IsPathFullyQualified(path) || path.StartsWith(@"\\") || !path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException();
        return result;
    }
#endif

    private static readonly int Session = Process.GetCurrentProcess().SessionId;
    private static readonly string Prefix = "Uneekor.Link." + Session + "." +
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Config.ToUpperInvariant())));

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool WaitNamedPipe(string name, uint timeout);

    // A health probe must not impersonate WPF or consume the settings connection.
    internal static bool SettingsReady() => WaitNamedPipe(@"\\.\pipe\" + Prefix + ".settings", 250);

    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle handle, out int process);
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeServerProcessId(SafePipeHandle handle, out int process);

    private Process CheckPeer(PipeStream pipe, bool server, bool settings)
    {
        int pid;
        bool valid = server ? GetNamedPipeClientProcessId(pipe.SafePipeHandle, out pid)
                            : GetNamedPipeServerProcessId(pipe.SafePipeHandle, out pid);
        if (!valid || pid <= 0) throw new UnauthorizedAccessException();
        var peer = Process.GetProcessById(pid);
        try
        {
            var expected = server == settings ? Launcher : Agent;
            if (peer.SessionId != Session ||
                !string.Equals(peer.MainModule?.FileName, expected, StringComparison.OrdinalIgnoreCase))
                throw new UnauthorizedAccessException();
            return peer;
        }
        catch { peer.Dispose(); throw; }
    }

    private static async Task<T> Read<T>(PipeStream pipe, CancellationToken stop)
    {
        var size = new byte[4];
        await pipe.ReadExactlyAsync(size, stop);
        int length = BinaryPrimitives.ReadInt32LittleEndian(size);
        if (length is <= 0 or > 8192) throw new InvalidDataException();
        var data = new byte[length];
        await pipe.ReadExactlyAsync(data, stop);
        return JsonSerializer.Deserialize<T>(data) ?? throw new InvalidDataException();
    }

    private static async Task Write<T>(PipeStream pipe, T message, CancellationToken stop)
    {
        var data = JsonSerializer.SerializeToUtf8Bytes(message);
        if (data.Length > 8192) throw new InvalidDataException();
        var size = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(size, data.Length);
        await pipe.WriteAsync(size, stop);
        await pipe.WriteAsync(data, stop);
    }

    internal async Task<TReply> Call<T, TReply>(T request, CancellationToken stop,
        Func<Process, TReply, CancellationToken, Task<TReply>>? observe = null)
    {
        bool settings = typeof(T) == typeof(SettingsRequest);
        using var client = new NamedPipeClientStream(".", Prefix + (settings ? ".settings" : ".window"),
            PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly,
            System.Security.Principal.TokenImpersonationLevel.Identification);
        await client.ConnectAsync(settings ? 1500 : 400, stop);
        using var peer = CheckPeer(client, false, settings);
        // Pin the verified process before sending Exit. A later PID lookup can find a replacement.
        if (observe != null) _ = peer.SafeHandle;
        await Write(client, request, stop);
        var result = await Read<TReply>(client, stop);
        return observe == null ? result : await observe(peer, result, stop);
    }

    internal async Task Listen<T, TReply>(Func<T, CancellationToken, Task<TReply>> handle, CancellationToken stop,
        Func<T, TReply, CancellationToken, Task>? afterReply = null)
    {
        bool settings = typeof(T) == typeof(SettingsRequest);
        while (!stop.IsCancellationRequested)
        {
            try
            {
                using var pipe = new NamedPipeServerStream(Prefix + (settings ? ".settings" : ".window"),
                    PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await pipe.WaitForConnectionAsync(stop);
                using var peer = CheckPeer(pipe, true, settings);
                using var request = CancellationTokenSource.CreateLinkedTokenSource(stop);
                request.CancelAfter(TimeSpan.FromSeconds(settings ? 4 : 12));
                var input = await Read<T>(pipe, request.Token);
                if (input is WindowRequest window && window.Action.Product() != null)
                    request.CancelAfter(TimeSpan.FromSeconds(89));
                var result = await handle(input, request.Token);
                await Write(pipe, result, request.Token);
                if (afterReply != null) await afterReply(input, result, request.Token);
            }
            catch (Exception) when (!stop.IsCancellationRequested)
            {
                // Never include pipe data or registration credentials in logs.
                await Task.Delay(100, stop);
            }
        }
    }
}
