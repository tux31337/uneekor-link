#nullable enable
using System;
using System.Security.AccessControl;
using System.Security.Principal;

namespace UneekorLauncher.Link.GameUpdates;

// Setup, the desktop client and the elevated worker must agree on the exact
// demand-only action, including who may change it.
internal static class RefineTask
{
    internal static string Source(bool view) => view ? "Uneekor.Link.ViewSetup" : "Uneekor.Link.RefineUpdate";
    internal static string Descriptor(SecurityIdentifier user) =>
        $"O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;{user.Value})";

    private static bool Admin(SecurityIdentifier? sid) => sid != null &&
        (sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid) || sid.IsWellKnown(WellKnownSidType.LocalSystemSid));

    internal static bool Protected(string descriptor, SecurityIdentifier? taskUser = null)
    {
        var sd = new RawSecurityDescriptor(descriptor);
        const string servicing = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
        if ((!Admin(sd.Owner) && !(taskUser == null && sd.Owner?.Value == servicing)) ||
            sd.DiscretionaryAcl == null) return false;
        const int read = (int)(FileSystemRights.ReadAndExecute | FileSystemRights.Synchronize);
        bool runnable = false;
        foreach (GenericAce entry in sd.DiscretionaryAcl)
        {
            if (entry is not CommonAce rule || rule.AceQualifier != AceQualifier.AccessAllowed) return false;
            if (Admin(rule.SecurityIdentifier)) continue;
            // File and directory checks walk every descendant separately. The
            // inherited generic masks on Program Files apply only to children.
            if (taskUser == null && (rule.SecurityIdentifier.Value == servicing ||
                rule.AceFlags.HasFlag(AceFlags.InheritOnly))) continue;
            if ((rule.AccessMask & ~read) != 0) return false;
            if (taskUser == null) continue;
            if (!taskUser.Equals(rule.SecurityIdentifier)) return false;
            if (!rule.AceFlags.HasFlag(AceFlags.InheritOnly) &&
                (rule.AccessMask & (int)FileSystemRights.ReadAndExecute) == (int)FileSystemRights.ReadAndExecute)
                runnable = true;
        }
        return taskUser == null || runnable;
    }

    internal static bool Matches(dynamic task, bool view, SecurityIdentifier user)
    {
        dynamic def = task.Definition;
        string owner = def.Principal.UserId;
        if (owner != user.Value && (string.IsNullOrEmpty(owner) || owner.StartsWith("S-1-", StringComparison.Ordinal) ||
            !new NTAccount(owner).Translate(typeof(SecurityIdentifier)).Equals(user))) return false;
        if (def.RegistrationInfo.Source != Source(view) || !Protected((string)task.GetSecurityDescriptor(5), user) ||
            (int)def.Principal.LogonType != 3 || (int)def.Principal.RunLevel != 1 ||
            (int)def.Triggers.Count != 0 || (int)def.Actions.Count != 1 || !def.Settings.AllowDemandStart ||
            def.Settings.StartWhenAvailable || def.Settings.Hidden || (int)def.Settings.MultipleInstances != 2 ||
            def.Settings.StopIfGoingOnBatteries || def.Settings.DisallowStartIfOnBatteries ||
            def.Settings.ExecutionTimeLimit != "PT0S") return false;
        dynamic action = def.Actions.Item(1);
        return (int)action.Type == 0 && action.Path == RefinePackage.Helper &&
            action.WorkingDirectory == RefinePackage.Root &&
            (view ? (string?)action.Arguments == "--view" : string.IsNullOrEmpty((string?)action.Arguments));
    }

    internal static void Check(object entry, bool view, SecurityIdentifier user, bool running = false)
    {
        dynamic task = entry;
        if (!task.Enabled || (int)task.State != (running ? 4 : 3) || !Matches(entry, view, user))
            throw new UnauthorizedAccessException();
    }

    internal static void Demand(object entry, bool view, SecurityIdentifier user)
    {
        Check(entry, view, user);
        ((dynamic)entry).Run(null);
    }

    internal static void Approved(bool view, bool running = false, bool start = false)
    {
        dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true)!)!;
        scheduler.Connect();
        object task = scheduler.GetFolder(@"\").GetTask(RefinePackage.TaskName(view));
        using var identity = WindowsIdentity.GetCurrent();
        if (start) Demand(task, view, identity.User!);
        else Check(task, view, identity.User!, running);
    }
}
