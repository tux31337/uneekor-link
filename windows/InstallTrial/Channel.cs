#nullable disable
using Microsoft.Win32.SafeHandles;
using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Link025
{
    internal static class Channel
    {
        private const PipeAccessRights ClientRights = PipeAccessRights.ReadData |
            PipeAccessRights.WriteData | PipeAccessRights.ReadAttributes | PipeAccessRights.Synchronize;

        [StructLayout(LayoutKind.Sequential)]
        private struct Attributes
        {
            public int Size;
            public IntPtr Descriptor;
            public int Inherit;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafePipeHandle CreateNamedPipe(string name, uint mode, uint flags,
            uint instances, uint output, uint input, uint timeout, ref Attributes security);
        [DllImport("kernel32.dll")]
        private static extern bool GetNamedPipeClientSessionId(SafePipeHandle handle, out int session);
        [DllImport("kernel32.dll")]
        private static extern bool GetNamedPipeServerProcessId(SafePipeHandle handle, out int pid);

        internal static NamedPipeServerStream Open(Registration pc, SecurityIdentifier server)
        {
            var acl = new PipeSecurity();
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(new PipeAccessRule(server,
                PipeAccessRights.FullControl, AccessControlType.Allow));
            // Generic write includes FILE_CREATE_PIPE_INSTANCE. A client also needs
            // ReadAttributes to open the pipe when it is not the service account.
            acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(pc.User),
                ClientRights, AccessControlType.Allow));
            var pin = GCHandle.Alloc(acl.GetSecurityDescriptorBinaryForm(), GCHandleType.Pinned);
            try
            {
                var attributes = new Attributes {
                    Size = Marshal.SizeOf<Attributes>(), Descriptor = pin.AddrOfPinnedObject()
                };
                const uint Duplex = 3, Overlapped = 0x40000000, FirstInstance = 0x80000, RejectRemote = 8;
                var handle = CreateNamedPipe(@"\\.\pipe\" + pc.Pipe, Duplex | Overlapped | FirstInstance,
                    RejectRemote, 1, 4096, 4096, 500, ref attributes);
                if (handle.IsInvalid) throw new System.ComponentModel.Win32Exception();
                return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
            }
            finally { pin.Free(); }
        }

        private static async Task<byte[]> Read(Stream pipe, int count, CancellationToken stop)
        {
            var bytes = new byte[count];
            for (int i = 0; i < bytes.Length;)
            {
                int read = await pipe.ReadAsync(bytes, i, bytes.Length - i, stop);
                if (read == 0) throw new EndOfStreamException();
                i += read;
            }
            return bytes;
        }

        private static async Task<byte[]> Receive(Stream pipe, CancellationToken stop)
        {
            int size = BitConverter.ToInt32(await Read(pipe, 4, stop), 0);
            if (size < 1 || size > 35000) throw new InvalidDataException();
            return await Read(pipe, size, stop);
        }

        private static async Task Send(Stream pipe, byte[] bytes, CancellationToken stop)
        {
            await pipe.WriteAsync(BitConverter.GetBytes(bytes.Length), 0, 4, stop);
            await pipe.WriteAsync(bytes, 0, bytes.Length, stop);
        }

#if GAME_INSTALL_TRIAL
        // .NET 8's PipeDirection.InOut asks for generic write, including the right to
        // create another pipe instance. Keep the same client ACL as the 4.8 harness.
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafePipeHandle CreateFile(string path, PipeAccessRights access, uint share,
            IntPtr security, uint disposition, uint flags, IntPtr template);

        private static async Task<NamedPipeClientStream> Connect(Registration pc, CancellationToken stop)
        {
            const uint OpenExisting = 3, Overlapped = 0x40000000, SecuritySqosPresent = 0x100000, Identification = 0x10000;
            var clock = System.Diagnostics.Stopwatch.StartNew();
            while (clock.ElapsedMilliseconds < 5000)
            {
                var handle = CreateFile(@"\\.\pipe\" + pc.Pipe, ClientRights, 0, IntPtr.Zero,
                    OpenExisting, Overlapped | SecuritySqosPresent | Identification, IntPtr.Zero);
                if (!handle.IsInvalid) return new NamedPipeClientStream(PipeDirection.InOut, true, true, handle);
                int error = Marshal.GetLastWin32Error();
                handle.Dispose();
                if (error is not (2 or 121 or 231)) throw new IOException($"Trial pipe open failed ({error})");
                await Task.Delay(25, stop);
            }
            throw new TimeoutException();
        }
#endif

        internal static async Task<string> Call(Registration pc, int expectedPid, byte[] bytes,
            Func<bool> beforeSend = null)
        {
            using var timeout = new CancellationTokenSource(20000);
#if GAME_INSTALL_TRIAL
            using var pipe = await Connect(pc, timeout.Token);
#else
            using var pipe = new NamedPipeClientStream(".", pc.Pipe, ClientRights, PipeOptions.Asynchronous,
                TokenImpersonationLevel.Identification, HandleInheritability.None);
            // Windows can report ERROR_SEM_TIMEOUT while the single instance is being
            // recreated between clients. Only retry connection, never a transmitted request.
            for (int attempt = 0; ; attempt++)
            {
                try { await pipe.ConnectAsync(5000, timeout.Token); break; }
                catch (IOException e) when ((e.HResult & 0xffff) == 121 && attempt < 8)
                {
                    await Task.Delay(25, timeout.Token);
                }
            }
#endif
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out int pid) || pid != expectedPid)
                throw new InvalidOperationException("wrong_service");
            // A busy pipe may have taken several seconds to open. No start bytes
            // have crossed the boundary yet, so refusal is still definitive.
            bool Ready()
            {
                try { return beforeSend?.Invoke() == true; }
                catch (Exception) { return false; }
            }
            if (beforeSend != null && !Ready()) return "start_rejected";
            await Send(pipe, bytes, timeout.Token);
            var reply = Encoding.ASCII.GetString(await Receive(pipe, timeout.Token));
            if (reply != "recheck") return reply;
            // This is the same PID-pinned connection, after the service has
            // staged the files and persisted its one-shot start record.
            await Send(pipe, new byte[] { Ready() ? (byte)1 : (byte)0 }, timeout.Token);
            return Encoding.ASCII.GetString(await Receive(pipe, timeout.Token));
        }

#if !GAME_INSTALL_TRIAL
        internal static async Task Listen(Registration pc, Engine engine, CancellationToken stop,
            SecurityIdentifier server = null)
        {
            server ??= WindowsIdentity.GetCurrent().User;
            while (!stop.IsCancellationRequested)
            {
                using var pipe = Open(pc, server);
                try
                {
                    await pipe.WaitForConnectionAsync(stop);
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
                    timeout.CancelAfter(5000);
                    byte[] bytes = await Receive(pipe, timeout.Token);
                    if (!GetNamedPipeClientSessionId(pipe.SafePipeHandle, out int session)) continue;
                    string user = null;
                    pipe.RunAsClient(() => {
                        using var identity = WindowsIdentity.GetCurrent(true);
                        user = identity?.User?.Value;
                    });
                    bool Confirm()
                    {
                        timeout.CancelAfter(2000);
                        Send(pipe, Encoding.ASCII.GetBytes("recheck"), timeout.Token).GetAwaiter().GetResult();
                        var answer = Receive(pipe, timeout.Token).GetAwaiter().GetResult();
                        return answer.Length == 1 && answer[0] == 1 && !timeout.IsCancellationRequested;
                    }
                    string reply;
                    try { reply = engine.Handle(Request.Decode(bytes), user, session, Confirm); }
                    catch (InvalidDataException) { reply = "rejected"; }
                    catch (IOException) { reply = "recovery_pending"; }
                    timeout.CancelAfter(2000);
                    await Send(pipe, Encoding.ASCII.GetBytes(reply), timeout.Token);
                }
                catch (Exception e) when (e is IOException || e is InvalidDataException ||
                    e is UnauthorizedAccessException || e is OperationCanceledException)
                {
                    // Close a malformed or abandoned connection without reissuing a start.
                }
            }
        }
#endif
    }
}
