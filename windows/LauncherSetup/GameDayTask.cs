using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;

namespace Link025.Approval;

// Installer-side adapter. The installation id and worker hash come from the
// protected installer, never from an app request or the user's download cache.
internal sealed partial class GameDayTask
{
    private const int Interactive = 3, Highest = 1, Execute = 0, IgnoreNew = 2;
    private const int ValidateOnly = 1, Create = 2, Update = 4, NoPrincipalAce = 16;
    private readonly dynamic service, folder;
    private readonly SecurityIdentifier user;
    private readonly string source;
    private readonly string directory;
    private readonly string image;
    private readonly string digest;
    private string Name => "UneekorGameDayUpdate-" + user.Value;
    private string Descriptor => $"O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;{user.Value})";

    [DllImport("kernel32.dll")]
    private static extern int WTSGetActiveConsoleSessionId();

    internal GameDayTask(Guid installation, SecurityIdentifier owner, string workerSha256)
    {
        if (installation == Guid.Empty || !owner.IsAccountSid() || workerSha256.Length != 64 ||
            !workerSha256.All(c => c is >= '0' and <= '9' or >= 'A' and <= 'F')) throw new ArgumentException();
        user = owner;
        source = "Uneekor.GameDay.Update/" + installation.ToString("N");
        digest = workerSha256;
        directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "Uneekor", "GameDayUpdater");
        // This is an installer-owned worker, not the non-elevated launcher client.
        image = Path.Combine(directory, "UneekorGameDayWorker.exe");
        service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true));
        service.Connect();
        folder = service.GetFolder(@"\");
    }

    private dynamic Definition(bool enabled)
    {
        dynamic task = service.NewTask(0);
        task.RegistrationInfo.Source = source;
        task.RegistrationInfo.Description = "Uneekor GameDay update requested by the signed-in owner";
        task.Principal.UserId = user.Value;
        task.Principal.LogonType = Interactive;
        task.Principal.RunLevel = Highest;
        task.Settings.Enabled = enabled;
        task.Settings.AllowDemandStart = true;
        task.Settings.DisallowStartIfOnBatteries = false;
        task.Settings.StopIfGoingOnBatteries = false;
        task.Settings.StartWhenAvailable = false;
        task.Settings.MultipleInstances = IgnoreNew;
        task.Settings.ExecutionTimeLimit = "PT0S";
        dynamic action = task.Actions.Create(Execute);
        action.Path = image;
        action.WorkingDirectory = directory;
        return task;
    }

    private bool SamePrincipal(string account)
    {
        if (account == user.Value) return true;
        if (string.IsNullOrWhiteSpace(account) || account.StartsWith("S-1-", StringComparison.Ordinal)) return false;
        try { return new NTAccount(account).Translate(typeof(SecurityIdentifier)).Equals(user); }
        catch (IdentityNotMappedException) { return false; }
    }

    private static bool Administrative(SecurityIdentifier id) =>
        id.IsWellKnown(WellKnownSidType.LocalSystemSid) || id.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid);

    private bool Protected(string descriptor, bool task)
    {
        var sd = new RawSecurityDescriptor(descriptor);
        if (sd.Owner == null || !Administrative(sd.Owner) || sd.DiscretionaryAcl == null) return false;
        bool executable = false;
        foreach (GenericAce raw in sd.DiscretionaryAcl)
        {
            if (raw is not CommonAce ace || ace.AceQualifier != AceQualifier.AccessAllowed) return false;
            if (Administrative(ace.SecurityIdentifier)) continue;
            const int read = (int)(FileSystemRights.ReadAndExecute | FileSystemRights.Synchronize);
            if ((ace.AccessMask & ~read) != 0 || (task && !user.Equals(ace.SecurityIdentifier))) return false;
            if (user.Equals(ace.SecurityIdentifier) && (ace.AccessMask & (int)FileSystemRights.ExecuteFile) != 0)
                executable = true;
        }
        return !task || executable;
    }

    private FileStream LockWorker()
    {
        const AccessControlSections sections = AccessControlSections.Owner | AccessControlSections.Access;
        foreach (var path in new[] { Path.GetDirectoryName(directory), directory, image })
        {
            FileSystemInfo item = path == image ? (FileSystemInfo)new FileInfo(path) : new DirectoryInfo(path);
            if (!item.Exists || item.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
            FileSystemSecurity acl = item is FileInfo file ? (FileSystemSecurity)file.GetAccessControl(sections)
                : ((DirectoryInfo)item).GetAccessControl(sections);
            if (!Protected(acl.GetSecurityDescriptorSddlForm(sections), false)) throw new UnauthorizedAccessException();
        }
        var stream = File.OpenRead(image);
        try
        {
            using var sha = SHA256.Create();
            if (BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "") != digest)
                throw new InvalidDataException("Unexpected GameDay worker");
            return stream;
        }
        catch { stream.Dispose(); throw; }
    }

    private Registration Inspect(dynamic task, string descriptor)
    {
        if (task == null) return Registration.Absent;
        if (task.RegistrationInfo.Source != source || !SamePrincipal((string)task.Principal.UserId) ||
            !Protected(descriptor, true)) return Registration.Foreign;
        if ((int)task.Principal.LogonType != Interactive || (int)task.Principal.RunLevel != Highest ||
            (int)task.Triggers.Count != 0 || (int)task.Actions.Count != 1 ||
            (int)task.Settings.MultipleInstances != IgnoreNew || !task.Settings.AllowDemandStart ||
            task.Settings.StartWhenAvailable || task.Settings.Hidden || task.Settings.DisallowStartIfOnBatteries ||
            task.Settings.StopIfGoingOnBatteries || task.Settings.ExecutionTimeLimit != "PT0S")
            return Registration.Damaged;
        dynamic action = task.Actions.Item(1);
        if ((int)action.Type != Execute || action.Path != image || action.WorkingDirectory != directory ||
            !string.IsNullOrEmpty((string)action.Arguments)) return Registration.Damaged;
        return task.Settings.Enabled ? Registration.Enabled : Registration.Disabled;
    }

    private dynamic Find(dynamic store)
    {
        try { return store.GetTask(Name); }
        catch (FileNotFoundException) { return null; }
        catch (COMException e) when (e.HResult == unchecked((int)0x80070002)) { return null; }
    }

    private Registration Read(dynamic entry) => entry == null ? Registration.Absent :
        Inspect(entry.Definition, (string)entry.GetSecurityDescriptor(5));

    private bool CurrentUser(bool elevated)
    {
        using var identity = WindowsIdentity.GetCurrent();
        using var process = Process.GetCurrentProcess();
        return Environment.Is64BitProcess && Environment.UserInteractive && process.SessionId > 0 &&
            process.SessionId == WTSGetActiveConsoleSessionId() && user.Equals(identity.User) &&
            new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) == elevated;
    }

    // A local installer calls this in the original user's elevated session.
    // Approval cancellation, a different account or a running task leaves it alone.
    internal Operation Apply(Change change, bool consent)
    {
        if (!CurrentUser(true)) return Operation.Block;
        return ApplyTo((object)folder, LockWorker, change, consent);
    }

    private Operation ApplyTo(dynamic store, Func<IDisposable> lockWorker, Change change, bool consent)
    {
        dynamic before = Find(store);
        Registration state = Read(before);
        Operation plan = SetupPolicy.Plan(state, change, sameUser: true, consent);
        if (plan is Operation.Block or Operation.Keep) return plan;
        if (before != null && (int)before.State is not (1 or 3)) return Operation.Block;
        if (plan == Operation.Remove)
        {
            store.DeleteTask(Name, 0);
            if (Find(store) != null) throw new InvalidOperationException("Task still present");
            return plan;
        }
        bool enabled = plan != Operation.Disable &&
            !(change == Change.Repair && before != null && !(bool)before.Enabled);
        using var worker = enabled ? lockWorker() : null;
        dynamic next = Definition(enabled);
        folder.RegisterTaskDefinition(Name, next, ValidateOnly, user.Value, null, Interactive, Descriptor);
        int flags = (state == Registration.Absent ? Create : Update) | NoPrincipalAce;
        store.RegisterTaskDefinition(Name, next, flags, user.Value, null, Interactive, Descriptor);
        dynamic saved = Find(store);
        Registration actual = Read(saved);
        if (actual != (enabled ? Registration.Enabled : Registration.Disabled))
        {
            // A failed readback must not put a damaged command back into service.
            if (actual is not (Registration.Foreign or Registration.Absent))
            {
                if (state == Registration.Absent) store.DeleteTask(Name, 0);
                else saved.Enabled = false;
            }
            throw new InvalidDataException("Unexpected registered task");
        }
        return plan;
    }

    // Job delivery and the final Owner decision stay on the authenticated
    // channel. There is no remote path, command line, trigger or stored password.
    internal Guid Request()
    {
        if (!CurrentUser(false)) throw new UnauthorizedAccessException();
        using var worker = LockWorker();
        return RequestFrom((object)folder);
    }

    private Guid RequestFrom(dynamic store)
    {
        dynamic entry = Find(store);
        if (Read(entry) != Registration.Enabled || (int)entry.State != 3) throw new InvalidOperationException();
        Guid instance = Guid.Parse((string)entry.Run(null).InstanceGuid);
        if (instance == Guid.Empty) throw new InvalidDataException("No scheduler instance");
        return instance;
    }
}
