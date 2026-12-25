using System.Security.Principal;
using Microsoft.Win32;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.RefineUpdater;

internal static class DemoSetup
{
    internal static int Configure(string[] args, SecurityIdentifier owner)
    {
        if (args is not ["--enable-demo" or "--disable-demo", { Length: 64 } pin] ||
            !pin.All(char.IsAsciiHexDigitUpper) || !Deployment.ConsoleOwner(owner)) return 2;
        dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true)!)!;
        scheduler.Connect();
        object folder = scheduler.GetFolder(@"\");
        using var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        using var existing = machine.OpenSubKey(DemoLayout.Key);
        bool remove = args[0] == "--disable-demo";
        if (remove ? DemoLayout.ApprovedKey() != pin : existing != null) return 3;
        foreach (var product in Enum.GetValues<InstallProduct>())
        {
            dynamic? task = Setup.Find(folder, RefinePackage.TaskName(product));
            if (task == null) continue;
            if (!remove || (int)task.State is not (1 or 3) || !RefineTask.Matches(task, product, owner)) return 4;
        }

        int Apply(bool view, bool disable) =>
            Setup.Apply((object)scheduler, folder, owner, view ? InstallProduct.View : InstallProduct.RefinePlus, disable, () => true);
        if (remove)
        {
            if (Apply(false, true) != 0 || Apply(true, true) != 0) return 5;
            machine.DeleteSubKey(DemoLayout.Key);
            return 0;
        }

        // Runtime prerequisites (QR, grant, actual game versions and idle
        // processes) are checked on demand. Setup needs no PC credentials.
        bool complete = false;
        try
        {
            using (var consent = machine.CreateSubKey(DemoLayout.Key))
            {
                consent.SetValue("Owner", owner.Value);
                consent.SetValue("KeyHash", pin);
            }
            Deployment.Verify();
            RefinePackage.Load();
            if (File.Exists(ViewPackage.Claim) || File.Exists(RefinePackage.Claim)) return 6;
            if (Apply(true, false) != 0 || Apply(false, false) != 0) return 7;
            RefineTask.Approved(InstallProduct.View);
            RefineTask.Approved(InstallProduct.RefinePlus);
            complete = true;
            return 0;
        }
        finally
        {
            if (!complete)
            {
                // Revoke authorization even if Task Scheduler becomes unavailable.
                machine.DeleteSubKey(DemoLayout.Key, false);
                try { Apply(false, true); }
                finally { Apply(true, true); }
            }
        }
    }
}
