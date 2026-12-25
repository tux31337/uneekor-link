using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;

namespace Link025.Approval;

// Only a temporary, on-demand test. The action is an embedded no-op NSIS
// fixture. No launcher path, package, command or password is accepted.
internal sealed class ApprovalTask
{
    private const int Interactive = 3, Highest = 1, Execute = 0, IgnoreNew = 2;
    private const int ValidateOnly = 1, CreateOnly = 2, NoPrincipalAce = 16, Ready = 3;
    private static readonly SecurityIdentifier Admins = new(WellKnownSidType.BuiltinAdministratorsSid, null);
    private static readonly SecurityIdentifier SystemAccount = new(WellKnownSidType.LocalSystemSid, null);
    private readonly dynamic scheduler;
    private readonly dynamic folder;
    private readonly SecurityIdentifier user;
    private readonly string directory;
    private readonly string image;
    internal string Name { get; }

    internal ApprovalTask(Guid id, SecurityIdentifier user)
    {
        this.user = user;
        Name = "UneekorLink025Approval-" + id.ToString("N");
        directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Name);
        image = Path.Combine(directory, "ApprovalProbe.exe");
        scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true));
        scheduler.Connect();
        folder = scheduler.GetFolder(@"\");
    }

    private string Descriptor => $"O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;{user.Value})";

    private dynamic Definition()
    {
        dynamic task = scheduler.NewTask(0);
        task.RegistrationInfo.Description = "Temporary Uneekor Link GameDay permission check. No game installation.";
        task.Principal.UserId = user.Value;
        task.Principal.LogonType = Interactive;
        task.Principal.RunLevel = Highest;
        task.Settings.AllowDemandStart = true;
        task.Settings.DisallowStartIfOnBatteries = false;
        task.Settings.StopIfGoingOnBatteries = false;
        task.Settings.StartWhenAvailable = false;
        task.Settings.MultipleInstances = IgnoreNew;
        task.Settings.ExecutionTimeLimit = "PT30S";
        dynamic action = task.Actions.Create(Execute);
        action.Path = image;
        action.Arguments = "/S";
        action.WorkingDirectory = directory;
        return task;
    }

    private bool Matches(dynamic task)
    {
        string principal = task.Principal.UserId;
        if (principal != user.Value &&
            !new NTAccount(principal).Translate(typeof(SecurityIdentifier)).Equals(user)) return false;
        if ((int)task.Principal.LogonType != Interactive || (int)task.Principal.RunLevel != Highest ||
            (int)task.Triggers.Count != 0 || (int)task.Actions.Count != 1 ||
            (int)task.Settings.MultipleInstances != IgnoreNew || !task.Settings.AllowDemandStart ||
            task.Settings.StartWhenAvailable || task.Settings.Hidden) return false;
        dynamic action = task.Actions.Item(1);
        return (int)action.Type == Execute && action.Path == image && action.Arguments == "/S" &&
            action.WorkingDirectory == directory;
    }

    private bool Protected(string descriptor)
    {
        var security = new RawSecurityDescriptor(descriptor);
        if (!Admins.Equals(security.Owner) && !SystemAccount.Equals(security.Owner)) return false;
        bool runnable = false;
        foreach (CommonAce ace in security.DiscretionaryAcl)
        {
            if (ace.AceQualifier != AceQualifier.AccessAllowed) return false;
            if (Admins.Equals(ace.SecurityIdentifier) || SystemAccount.Equals(ace.SecurityIdentifier)) continue;
            const int readExecute = (int)(FileSystemRights.ReadAndExecute | FileSystemRights.Synchronize);
            if (!user.Equals(ace.SecurityIdentifier) || (ace.AccessMask & ~readExecute) != 0) return false;
            runnable = (ace.AccessMask & (int)FileSystemRights.ExecuteFile) != 0;
        }
        return runnable;
    }

    internal void CheckDefinition()
    {
        EnsureAbsent();
        var permissions = FolderAccess();
        Program.Require(ProtectedFolder(permissions), "Unexpected folder access");
        permissions.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.Write, AccessControlType.Allow));
        Program.Require(!ProtectedFolder(permissions), "Write access on the fixture directory accepted");
        Console.WriteLine("PASS staging folder ACL, ordinary user writes rejected in memory");
        dynamic task = Definition();
        Program.Require(Matches(task) && Protected(Descriptor), "Unexpected task definition or rights");
        // TASK_VALIDATE_ONLY checks the native XML without registering a task.
        folder.RegisterTaskDefinition(Name, task, ValidateOnly, user.Value, null, Interactive, Descriptor);
        Console.WriteLine("PASS Task Scheduler validated the XML without registration");
        task.Principal.RunLevel = 0;
        Program.Require(!Matches(task), "Unexpected privilege level accepted");
        task.Principal.RunLevel = Highest;
        task.Principal.UserId = SystemAccount.Value;
        Program.Require(!Matches(task), "Different Windows identity accepted");
        task.Principal.UserId = user.Value;
        task.Actions.Item(1).Arguments = "/S /D=other";
        Program.Require(!Matches(task), "Unexpected arguments accepted");
        task.Actions.Item(1).Arguments = "/S";
        task.Actions.Item(1).Path = Path.Combine(directory, "Other.exe");
        Program.Require(!Matches(task), "Unexpected file accepted");
        task.Actions.Item(1).Path = image;
        task.Triggers.Create(9);
        Program.Require(!Matches(task), "Unexpected automatic trigger accepted");
        Program.Require(!Protected(Descriptor.Replace("FRFX", "FA")), "Editable action accepted");
        Console.WriteLine("PASS alternate user, privilege level, arguments, path, trigger and write access rejected");
    }

    private DirectorySecurity FolderAccess()
    {
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.SetOwner(Admins);
        void Grant(SecurityIdentifier who, FileSystemRights rights) => acl.AddAccessRule(
            new FileSystemAccessRule(who, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None, AccessControlType.Allow));
        Grant(Admins, FileSystemRights.FullControl);
        Grant(SystemAccount, FileSystemRights.FullControl);
        Grant(user, FileSystemRights.ReadAndExecute);
        return acl;
    }

    private bool ProtectedFolder(DirectorySecurity acl) => acl.AreAccessRulesProtected &&
        Protected(acl.GetSecurityDescriptorSddlForm(AccessControlSections.Owner | AccessControlSections.Access));

    internal void EnsureAbsent()
    {
        Program.Require(!Directory.Exists(directory) && !File.Exists(directory), "Trial directory present");
        try { folder.GetTask(Name); }
        catch (FileNotFoundException) { return; }
        catch (COMException error) when (error.HResult == unchecked((int)0x80070002)) { return; }
        throw new InvalidOperationException("Trial task present");
    }

    internal void RegisterTemporarily(byte[] probe)
    {
        using var ready = EventWaitHandle.OpenExisting(@"Local\" + Name + "-ready");
        using var finish = EventWaitHandle.OpenExisting(@"Local\" + Name + "-finish");
        EnsureAbsent();
        var info = Directory.CreateDirectory(directory, FolderAccess());
        Program.Require(!info.Attributes.HasFlag(FileAttributes.ReparsePoint) && ProtectedFolder(info.GetAccessControl()) &&
            !info.EnumerateFileSystemInfos().Any(), "Unsafe staging directory");
        string context = Path.Combine(directory, "expected.ini");
        bool registered = false, createdImage = false, createdContext = false;
        try
        {
            Program.CreateFile(image, probe);
            createdImage = true;
            Program.CreateFile(context, Program.Context());
            createdContext = true;
            using var locked = File.Open(image, FileMode.Open, FileAccess.Read, FileShare.Read);
            Program.Require(File.ReadAllBytes(image).SequenceEqual(probe), "Unexpected probe image");
            dynamic task = folder.RegisterTaskDefinition(Name, Definition(), CreateOnly | NoPrincipalAce,
                user.Value, null, Interactive, Descriptor);
            registered = true;
            Program.Require(Matches(task.Definition) && Protected((string)task.GetSecurityDescriptor(5)),
                "Unexpected task or owner permissions");
            ready.Set();
            // Clean up even if the unprivileged caller exits unexpectedly.
            finish.WaitOne(TimeSpan.FromSeconds(90));
        }
        finally
        {
            try
            {
                if (registered) folder.DeleteTask(Name, 0);
            }
            finally
            {
                Program.Require(!File.GetAttributes(directory).HasFlag(FileAttributes.ReparsePoint), "Path changed");
                if (createdImage) File.Delete(image);
                if (createdContext) File.Delete(context);
                Directory.Delete(directory);
            }
            EnsureAbsent();
        }
    }

    internal void RunTwice()
    {
#if REMOTE_UPDATER_TRIAL
        using var requests = new UpdateRequests(Name, user);
#endif
        dynamic task = folder.GetTask(Name);
        Program.Require(Matches(task.Definition) && Protected((string)task.GetSecurityDescriptor(5)), "Task changed");
        Guid previous = Guid.Empty;
        for (int step = 1; step <= 2; step++)
        {
#if REMOTE_UPDATER_TRIAL
            requests.Receive();
            task = folder.GetTask(Name);
            Program.Require(Matches(task.Definition) && Protected((string)task.GetSecurityDescriptor(5)), "Task changed");
#endif
            Program.Require((int)task.State == Ready, "Task busy");
            DateTime before = task.LastRunTime;
            // Scheduler timestamps can be rounded to seconds. A stale success is not evidence of a new run.
            if (step == 2) Thread.Sleep(1200);
            dynamic run = task.Run(null);
            var instance = Guid.Parse((string)run.InstanceGuid);
            Program.Require(instance != Guid.Empty && instance != previous, "Duplicate task instance");
            previous = instance;
            var watch = Stopwatch.StartNew();
            do
            {
                Thread.Sleep(150);
                task = folder.GetTask(Name);
                Program.Require(watch.Elapsed.TotalSeconds < 25, "Timed out waiting for a new result");
            } while ((int)task.State != Ready || (DateTime)task.LastRunTime <= before);
            int result = task.LastTaskResult;
            Program.Require(result == 0, $"Probe returned {result}");
            Console.WriteLine($"PASS {step}/2 new task instance, silent NSIS, elevated, same session and HKCU profile");
#if REMOTE_UPDATER_TRIAL
            requests.Reply(instance);
#endif
        }
    }
}
