using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using UneekorLauncher.Software.Updates;
using UneekorLauncher.Link.GameUpdates;

// An empty hive created offline and opened by handle only. Never mount it
// under a predefined key or redirect HKCU for this or any other process.
internal sealed class PrivateRegistry : IDisposable
{
    [DllImport("offreg.dll", ExactSpelling = true)]
    private static extern int ORCreateHive(out IntPtr hive);
    [DllImport("offreg.dll", ExactSpelling = true)]
    private static extern int ORCloseHive(IntPtr hive);
    [DllImport("offreg.dll", ExactSpelling = true)]
    private static extern int ORSetKeySecurity(IntPtr hive, uint information, byte[] descriptor);
    [DllImport("offreg.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern int ORSaveHive(IntPtr hive, string path, uint major, uint minor);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int RegLoadAppKey(string path, out SafeRegistryHandle key, int access, int options, int reserved);

    private readonly RegistryKey root, software, uninstall;
    internal readonly GameDayProduct Product;

    private static void Check(int error)
    {
        if (error != 0) throw new Win32Exception(error);
    }

    internal static RegistryKey OpenHive(string directory, bool create)
    {
        string path = Path.Combine(directory, "trial.hiv");
        if (create)
        {
            Check(ORCreateHive(out var hive));
            try
            {
                using var identity = WindowsIdentity.GetCurrent();
                var security = new RegistrySecurity();
                security.AddAccessRule(new RegistryAccessRule(identity.User!, RegistryRights.FullControl,
                    InheritanceFlags.ContainerInherit, PropagationFlags.None, AccessControlType.Allow));
                Check(ORSetKeySecurity(hive, 4, security.GetSecurityDescriptorBinaryForm()));
                Check(ORSaveHive(hive, path, 6, 1));
            }
            finally { Check(ORCloseHive(hive)); }
        }
        Check(RegLoadAppKey(path, out var handle, 0x2001f, 1, 0));
        return RegistryKey.FromHandle(handle);
    }

    internal PrivateRegistry(Fixture fixture, bool create)
    {
        root = OpenHive(fixture.DirectoryName, create);
        software = create ? root.CreateSubKey(GameDayProduct.ProductKey) :
            root.OpenSubKey(GameDayProduct.ProductKey, true) ?? throw new InvalidDataException();
        uninstall = create ? root.CreateSubKey(GameDayProduct.UninstallKey) :
            root.OpenSubKey(GameDayProduct.UninstallKey, true) ?? throw new InvalidDataException();
        if (create)
        {
            software.SetValue("Path", fixture.FileAt(Fixture.Main));
            software.SetValue("Version", Fixture.Old);
            uninstall.SetValue("UninstallString", fixture.FileAt("Uninstall.exe"));
            uninstall.SetValue("DisplayName", "Uneekor GameDay");
            uninstall.SetValue("DisplayIcon", fixture.FileAt(Fixture.Main));
            uninstall.SetValue("DisplayVersion", Fixture.Old);
            uninstall.SetValue("URLInfoAbout", "https://www.uneekor.com");
            uninstall.SetValue("Publisher", "Uneekor");
            uninstall.SetValue("Preserved", 42);
            software.Flush();
            uninstall.Flush();
        }
        Product = GameDayProduct.Open(root, () => GameDayInstallation.Inspect(fixture.Root).Version);
    }

    internal void Expect(string version)
    {
        Product.Confirm(new Version(version));
        if (uninstall.GetValue("Preserved") is not 42) throw new InvalidDataException("Changed unrelated value");
    }

    public void Dispose()
    {
        Product.Dispose();
        software.Dispose();
        uninstall.Dispose();
        root.Dispose();
    }
}
