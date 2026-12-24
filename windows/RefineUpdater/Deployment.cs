using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using UneekorLauncher.Link.GameUpdates;
#if LINK_INTERNAL_DEMO
using UneekorLauncher.Link;
#endif

namespace Uneekor.RefineUpdater;

internal static class Deployment
{
    [DllImport("kernel32.dll")]
    private static extern int WTSGetActiveConsoleSessionId();

    [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode)]
    private static extern bool WTSQuerySessionInformationW(IntPtr server, int session,
        int info, out IntPtr value, out int length);

    [DllImport("wtsapi32.dll")]
    private static extern void WTSFreeMemory(IntPtr value);

    // An over-the-shoulder elevation using a different administrator must
    // neither register a task nor write another user's HKCU.
    internal static bool ConsoleOwner(SecurityIdentifier owner)
    {
        using var process = Process.GetCurrentProcess();
        int session = process.SessionId;
        if (session <= 0 || session != WTSGetActiveConsoleSessionId()) return false;
        string Read(int info)
        {
            if (!WTSQuerySessionInformationW(IntPtr.Zero, session, info, out var value, out int length))
                throw new UnauthorizedAccessException();
            try { return length > 2 ? Marshal.PtrToStringUni(value)! : throw new UnauthorizedAccessException(); }
            finally { WTSFreeMemory(value); }
        }
        var account = new NTAccount(Read(7), Read(5)); // WTSDomainName, WTSUserName
        return owner.Equals(account.Translate(typeof(SecurityIdentifier)));
    }

    private static void CheckAccess(FileSystemInfo entry)
    {
        const AccessControlSections scope = AccessControlSections.Owner | AccessControlSections.Access;
        if (!entry.Exists || entry.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        FileSystemSecurity acl = entry is FileInfo file ? file.GetAccessControl(scope) :
            ((DirectoryInfo)entry).GetAccessControl(scope);
        if (!RefineTask.Protected(acl.GetSecurityDescriptorSddlForm(scope))) throw new UnauthorizedAccessException();
    }

    private static void CheckTree(DirectoryInfo directory)
    {
        CheckAccess(directory);
        foreach (var entry in directory.EnumerateFileSystemInfos())
        {
            if (entry is DirectoryInfo child) CheckTree(child);
            else CheckAccess(entry);
        }
    }

    internal static void Verify()
    {
#if LINK_GAME_SERVICE
        VerifyService();
        using var identity = WindowsIdentity.GetCurrent();
        GameService.Registration.Read().Verify(identity.User!, RefinePackage.Launcher);
#else
        RefinePackage.Plain(RefinePackage.Helper);
        RefinePackage.Plain(RefinePackage.Launcher);
        CheckAccess(Directory.GetParent(RefinePackage.Root)!);
#if LINK_INTERNAL_DEMO
        foreach (var component in new[] { "Launcher", "Agent", "RefineUpdater" })
            CheckTree(new DirectoryInfo(Path.Combine(DemoLayout.Home, component)));
        DemoBundle.Verify(DemoLayout.Home, DemoLayout.ApprovedKey());
#else
        foreach (string exe in new[] { RefinePackage.Helper, RefinePackage.Launcher })
        {
            CheckTree(new DirectoryInfo(Path.GetDirectoryName(exe)!));
            foreach (var extension in new[] { ".runtimeconfig.json", ".deps.json" })
                if (!File.Exists(Path.ChangeExtension(exe, extension))) throw new InvalidDataException();
            foreach (string image in new[] { exe, Path.ChangeExtension(exe, ".dll") })
            {
                InstallerTrust.Verify(image);
                using var signed = new X509Certificate2(X509Certificate.CreateFromSignedFile(image));
                if (signed.GetNameInfo(X509NameType.SimpleName, false) != "Uneekor, Inc")
                    throw new UnauthorizedAccessException();
            }
        }
#endif
#endif
    }

#if LINK_GAME_SERVICE
    internal static void VerifyService()
    {
        RefinePackage.Plain(GameService.Executable);
        CheckAccess(new DirectoryInfo(GameService.Root));
        CheckAccess(new FileInfo(GameService.Executable));
        CheckAccess(new FileInfo(GameService.Receipt));
        if (GameService.Digest(GameService.Executable) != GameService.Registration.Read().ServiceHash)
            throw new InvalidDataException("service_changed");
    }
#endif
}
