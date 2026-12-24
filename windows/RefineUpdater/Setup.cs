using System.Security.Principal;
using System.Runtime.InteropServices;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.RefineUpdater;

// Invoked only by the approved desktop installer. Never register a task in
// response to a phone request, store credentials or accept an action path.
internal static class Setup
{
    private const int Interactive = 3, Highest = 1, Execute = 0, IgnoreNew = 2;
    private const int ValidateOnly = 1, CreateOnly = 2, NoPrincipalAce = 16;

    internal static int Configure(string[] args, SecurityIdentifier user)
    {
#if LINK_INTERNAL_DEMO
        return DemoSetup.Configure(args, user);
#else
        if (args is not ["--enable" or "--disable" or "--enable-view" or "--disable-view", var sid] ||
            sid != user.Value || !Deployment.ConsoleOwner(user)) return 2;
        dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true)!)!;
        scheduler.Connect();
        dynamic folder = scheduler.GetFolder(@"\");
        bool view = args[0] is "--enable-view" or "--disable-view";
        bool remove = args[0] is "--disable" or "--disable-view";
        return Apply((object)scheduler, (object)folder, user, view, remove, () => Ready(view));
#endif
    }

#if !LINK_INTERNAL_DEMO
    private static bool Ready(bool view)
    {
        Deployment.Verify();
        if (view) return !File.Exists(ViewPackage.Claim) && ViewPackage.Ready();
        RefinePackage.Load();
        return !File.Exists(RefinePackage.Claim) && RefinePackage.Registered(false) &&
            RefinePackage.Installed(false, RefinePackage.OldHash);
    }
#endif

    internal static dynamic? Find(dynamic folder, string name)
    {
        try { return folder.GetTask(name); }
        catch (FileNotFoundException) { return null; }
        catch (COMException error) when (error.HResult == unchecked((int)0x80070002)) { return null; }
    }

    internal static int Apply(object service, object store, SecurityIdentifier user, bool view,
        bool remove, Func<bool> ready)
    {
        dynamic scheduler = service, folder = store;
        string name = RefinePackage.TaskName(view), sid = user.Value;
        dynamic? existing = Find(store, name);
        if (existing != null)
        {
            if ((int)existing.State is not (1 or 3) || !RefineTask.Matches(existing, view, user)) return 3;
            // Re-running Setup must not re-enable a task the user has disabled.
            if (!remove) return 0;
            folder.DeleteTask(name, 0);
            return Find(store, name) == null ? 0 : 3;
        }
        if (remove) return 0;
        if (!ready()) return 4;
        dynamic spec = scheduler.NewTask(0);
        spec.RegistrationInfo.Source = RefineTask.Source(view);
        spec.RegistrationInfo.Description = view ? "Uneekor VIEW setup for the signed-in launcher" : "Uneekor Refine+ verified update for the signed-in launcher";
        spec.Principal.UserId = sid;
        spec.Principal.LogonType = Interactive;
        spec.Principal.RunLevel = Highest;
        spec.Settings.AllowDemandStart = true;
        spec.Settings.DisallowStartIfOnBatteries = false;
        spec.Settings.StopIfGoingOnBatteries = false;
        spec.Settings.StartWhenAvailable = false;
        spec.Settings.MultipleInstances = IgnoreNew;
        spec.Settings.ExecutionTimeLimit = "PT0S";
        dynamic action = spec.Actions.Create(Execute);
        if (view) action.Arguments = "--view";
        action.Path = RefinePackage.Helper;
        action.WorkingDirectory = RefinePackage.Root;
        var acl = RefineTask.Descriptor(user);
        folder.RegisterTaskDefinition(name, spec, ValidateOnly, sid, null, Interactive, acl);
        folder.RegisterTaskDefinition(name, spec, CreateOnly | NoPrincipalAce, sid, null, Interactive, acl);
        dynamic? saved = Find(store, name);
        if (saved is null || !RefineTask.Matches((object)saved, view, user)) return 3;
        if (saved.Enabled && (int)saved.State == 3) return 0;
        if ((int)saved.State == 1) folder.DeleteTask(name, 0);
        return 3;
    }
}
