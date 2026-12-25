using System.Security.Principal;
using Uneekor.RefineUpdater;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;

using var identity = WindowsIdentity.GetCurrent();
if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) || args.Length != 0)
    throw new InvalidOperationException("Use a non-elevated terminal without arguments");
var user = identity.User!;
static void Expect(bool condition, string test)
{
    if (!condition) throw new InvalidDataException(test);
}

Expect(Deployment.ConsoleOwner(user), "Use the active Windows desktop account");
#if LINK_GAME_SERVICE
Expect(RefinePackage.Helper == GameService.Executable &&
    RefinePackage.TaskName(InstallProduct.GameDay) == GameService.Name + ".GameDay" &&
    RefinePackage.TaskName(InstallProduct.View) == GameService.Name + ".VIEW" &&
    RefinePackage.TaskName(InstallProduct.RefinePlus) == GameService.Name + ".RefinePlus", "service-only actions");
Expect(RefinePackage.Load() == RefinePackage.Observed, "internal signed Refine+ inventory");
#elif LINK_INTERNAL_DEMO
Expect(!ViewSetupConsent.Enabled && !ViewSetupConsent.Desktop, "unprotected client");
Expect(RefinePackage.Launcher == DemoLayout.Launcher &&
    RefinePackage.TaskName(InstallProduct.View).StartsWith("UneekorLinkDemo025-") &&
    RefinePackage.TaskName(InstallProduct.RefinePlus).StartsWith("UneekorLinkDemo025-"), "demo-only paths and tasks");
#else
const string original = @"C:\Uneekor\Launcher\UneekorLauncher.exe";
Expect(ViewSetupConsent.Select(original, true, false, false) == RefinePackage.Launcher, "protected launcher after restart");
Expect(ViewSetupConsent.Select(original, false, false, false) == original, "previous launcher after removal");
Expect(ViewSetupConsent.Select(original, true, true, false) == original, "isolated profile");
Expect(ViewSetupConsent.Select(original, true, true, true) == RefinePackage.Launcher, "opted-in review profile");
#endif
Expect(Setup.Configure(["--enable-view", "S-1-5-18"], user) == 2, "alternate account");
Expect(Setup.Configure(["--enable-view", user.Value, "extra"], user) == 2, "unexpected parameter");
Expect(RefineTask.Protected("O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)"), "read-only install");
Expect(!RefineTask.Protected("O:BAG:BAD:P(A;;FA;;;SY)(A;;FW;;;BU)"), "writable install");
Expect(!RefineTask.Protected($"O:{user.Value}G:BAD:P(A;;FA;;;SY)(A;;FRFX;;;BU)"), "writable owner");
var programFiles = new DirectoryInfo(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));
const System.Security.AccessControl.AccessControlSections sections =
    System.Security.AccessControl.AccessControlSections.Owner | System.Security.AccessControl.AccessControlSections.Access;
Expect(RefineTask.Protected(programFiles.GetAccessControl(sections).GetSecurityDescriptorSddlForm(sections)), "Program Files ACL");
dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true)!)!;
scheduler.Connect();
foreach (var product in Enum.GetValues<InstallProduct>())
{
    var store = new TrialFolder((object)scheduler, product, user);
    int Install(bool allowed = true) => Setup.Apply((object)scheduler, store, user, product, false, () => allowed);
    int Remove() => Setup.Apply((object)scheduler, store, user, product, true, () => throw new InvalidOperationException());
    void Request() => RefineTask.Demand(store, product, user);
    void Denied()
    {
        int starts = store.Starts;
        try { Request(); }
        catch (UnauthorizedAccessException) when (store.Starts == starts) { return; }
        throw new InvalidDataException("Invalid task started");
    }

    Expect(Install(false) == 4 && store.Writes == 0, "prerequisites");
    Expect(Install() == 0 && Install() == 0 && store.Writes == 1 && store.Starts == 0, "one registration");
    Request();
    Request();
    Expect(store.Writes == 1 && store.Starts == 2, "no second setup");
    store.Running = true;
    RefineTask.Check(store, product, user, running: true);
    Denied();
    Expect(Remove() == 3 && Install() == 3, "active task");
    store.Running = false;
    store.Definition.Settings.Enabled = false;
    Expect(Install() == 0 && !store.Enabled && store.Writes == 1, "disabled preserved");
    Denied();
    store.Definition.Settings.Enabled = true;
    var originalXml = (string)store.Definition.XmlText;
    foreach (Action change in new Action[] {
        () => store.Definition.Actions.Item(1).Arguments = "--other",
        () => store.Definition.Actions.Item(1).WorkingDirectory = Path.GetTempPath(),
        () => store.Definition.Actions.Item(1).Path = Environment.ProcessPath,
        () => store.Definition.Triggers.Create(9),
        () => store.Definition.Principal.RunLevel = 0,
        () => store.Definition.Principal.UserId = "S-1-5-18",
        () => store.Definition.RegistrationInfo.Source = "unrelated",
        () => store.Descriptor = store.Descriptor.Replace("FRFX", "FA")
    })
    {
        change();
        Denied();
        Expect(Remove() == 3 && Install() == 3 && store.Writes == 1, "foreign or changed task preserved");
        store.Definition.XmlText = originalXml;
        store.Descriptor = RefineTask.Descriptor(user);
    }
    Expect(Remove() == 0 && Remove() == 0 && !store.Present, "idempotent removal");
    store.DisableOnSave = true;
    Expect(Install() == 3 && !store.Present, "failed registration rolled back");
    Console.WriteLine($"{RefineTask.Source(product)}: native XML validated, simulated registration x1, demand x2, changes rejected, removal and rollback OK");
}
Console.WriteLine("No system tasks created, no elevation or game execution.");

internal sealed class TrialFolder(object service, InstallProduct product, SecurityIdentifier user)
{
    public dynamic Definition { get; private set; } = null!;
    public bool Present => Definition != null;
    public bool Running, DisableOnSave;
    public int Writes, Starts;
    public bool Enabled => Definition.Settings.Enabled;
    public int State => Running ? 4 : Enabled ? 3 : 1;
    public string Descriptor = "";
    public string GetSecurityDescriptor(int mask) => mask == 5 ? Descriptor : throw new ArgumentException();
    public TrialFolder GetTask(string name) => Present && name == RefinePackage.TaskName(product)
        ? this : throw new FileNotFoundException();
    public void DeleteTask(string name, int flags)
    {
        if (GetTask(name) != this || flags != 0) throw new ArgumentException();
        Definition = null!;
    }

    public void RegisterTaskDefinition(string name, dynamic spec, int flags, string account,
        object? password, int logon, string acl)
    {
        if (name != RefinePackage.TaskName(product) || account != user.Value || password != null ||
            logon != 3 || acl != RefineTask.Descriptor(user) || Present) throw new InvalidDataException();
        dynamic scheduler = service;
        // Only the native validator sees the XML. Never pass any write flag to Windows.
        if (flags == 1)
        {
            scheduler.GetFolder(@"\").RegisterTaskDefinition(name, spec, 1, account, null, logon, acl);
            return;
        }
        if (flags != 18) throw new InvalidDataException();
        Definition = scheduler.NewTask(0);
        Definition.XmlText = spec.XmlText;
        if (DisableOnSave) Definition.Settings.Enabled = false;
        Descriptor = acl;
        Writes++;
    }

    public void Run(object? args)
    {
        if (args != null || State != 3) throw new InvalidDataException();
        Starts++;
    }
}
