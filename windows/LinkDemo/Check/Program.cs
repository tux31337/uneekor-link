using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using Uneekor.RefineUpdater;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;

using var identity = WindowsIdentity.GetCurrent();
if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
    throw new InvalidOperationException("Run the checks as the signed-in user, without elevation.");

static void Require(bool ok, string message)
{
    if (!ok) throw new InvalidDataException(message);
}

static void Reject(Action check, string message)
{
    try { check(); }
    catch (Exception e) when (e is InvalidDataException or UnauthorizedAccessException) { return; }
    throw new InvalidOperationException(message);
}

if (args is ["--flow"])
{
    await FlowChecks.Run();
    return;
}

if (args is ["--installed"])
{
    Deployment.Verify();
    RefinePackage.Load();
    foreach (bool view in new[] { true, false })
    {
        var product = view ? InstallProduct.View : InstallProduct.RefinePlus;
        RefineTask.Approved(product);
        var claim = view ? ViewPackage.Claim : RefinePackage.Claim;
        Console.WriteLine($"{RefineTask.Source(product)}: protected, demand only, claim={File.Exists(claim)}");
        if (!File.Exists(claim)) continue;
        byte[] bytes = File.ReadAllBytes(claim);
        Require(bytes.Length > 16, "Incomplete launch marker. Inspect the PC.");
        using var receipt = JsonDocument.Parse(bytes.AsMemory(16));
        var result = receipt.RootElement;
        Require(result.GetProperty("id").GetGuid() == new Guid(bytes.AsSpan(0, 16)) &&
            result.GetProperty("installed").GetBoolean() && result.GetProperty("exit").GetInt32() == 0 &&
            (view ? ViewPackage.Installed() : RefinePackage.Registered(true) &&
                RefinePackage.Installed(true, RefinePackage.Observed.RunHash)), "Installer or version not confirmed");
        Console.WriteLine(result);
    }
    return;
}

if (args is not ["--seal" or "--pc" or "--verify", var path]) throw new ArgumentException();
var stage = new DirectoryInfo(path);
Require(stage.Parent?.Name == "target" && System.Text.RegularExpressions.Regex.IsMatch(stage.Name, "^025-demo-[0-9a-f]{8}$"),
    "Expected a demo staging directory");
string home = Path.Combine(stage.FullName, "Deploy");
string helper = Path.Combine(home, "RefineUpdater");
string pinFile = Path.Combine(stage.FullName, "key-hash.txt");
string layout = Path.Combine(helper, "demo-space.json");

if (args[0] == "--seal")
{
    Require(!File.Exists(pinFile), "Build in a new directory");
    var target = Path.Combine(stage.Parent!.FullName, "025-live-1223", "after", "REFINE+_2.4.3");
    var large = new Dictionary<string, long>();
    if (Directory.Exists(target))
    {
        using var run = File.OpenRead(Path.Combine(target, RefinePackage.Executable));
        Require(Convert.ToHexString(SHA256.HashData(run)) == RefinePackage.Observed.RunHash, "Refine+ reference version");
        foreach (var file in new DirectoryInfo(target).EnumerateFiles("*", SearchOption.AllDirectories))
            if (file.Length >= 16 * 1024 * 1024)
                large.Add(Path.GetRelativePath(target, file.FullName), file.Length);
    }
    File.WriteAllBytes(layout, JsonSerializer.SerializeToUtf8Bytes(large));
    // Ephemeral build key. No certificate is installed and the private half
    // never leaves this process. The installer pins the public key hash.
    using var signer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
    var point = signer.ExportParameters(false).Q;
    byte[] key = [4, .. point.X!, .. point.Y!];
    byte[] Sign(byte[] bytes) => signer.SignData(bytes, HashAlgorithmName.SHA256,
        DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
    var inventory = RefinePackage.Observed.Inventory();
    File.WriteAllBytes(Path.Combine(helper, "demo.p256"), key);
    File.WriteAllBytes(Path.Combine(helper, "demo-refine.json"), inventory);
    File.WriteAllBytes(Path.Combine(helper, "demo-refine.sig"), Sign(inventory));
    File.WriteAllBytes(Path.Combine(helper, "demo-bundle.sig"), Sign(DemoBundle.Inventory(home)));
    File.WriteAllText(pinFile, Convert.ToHexString(SHA256.HashData(key)));
    Reject(() => RefinePackage.Verify(key, inventory, new byte[64]), "Untrusted Refine+ metadata");
    var extra = Path.Combine(home, "Agent", $"{Guid.NewGuid():N}.test");
    File.WriteAllText(extra, "must fail");
    try { Reject(() => DemoBundle.Verify(home, File.ReadAllText(pinFile)), "Unlisted file accepted"); }
    finally { File.Delete(extra); }
}
string pin = File.ReadAllText(pinFile);
Reject(() => DemoBundle.Verify(home, new string('0', 64)), "Wrong build key accepted");
DemoBundle.Verify(home, pin);
Console.WriteLine("Bundle OK: launcher 3.0.4, static Link, WebView2, Agent, worker and Refine+ inventory");
if (args[0] != "--pc") return;
Require(Deployment.ConsoleOwner(identity.User!), "Not the console owner");
Require(!Directory.Exists(DemoLayout.Home) && DemoLayout.ApprovedKey() == null, "Already installed");
Require(!ViewSetupConsent.Enabled && !ViewSetupConsent.Desktop, "Unexpected privileges");
Console.WriteLine($"Demo PC credential exists: {File.Exists(Path.Combine(DemoLayout.Profile, "pc.dpapi"))}");
foreach (bool view in new[] { true, false })
{
    bool applicable = view ? ViewPackage.Ready() : RefinePackage.Registered(false) &&
        RefinePackage.Installed(false, RefinePackage.OldHash) && !RefinePackage.Busy();
    if (!view && applicable) DemoStorage.CheckTree(RefinePackage.Game);
    var plan = FlowChecks.Plan(view);
    Require(!new RefineClient().Available(plan), "Uninstalled launcher must not activate");
    Require(DemoCache.Find(plan with { Version = "0.0.0" }) == null, "Wrong version accepted");
    string? found = DemoCache.Find(plan);
    var required = DemoStorage.Required(view, layout);
    var free = new DriveInfo("C").AvailableFreeSpace;
    Console.WriteLine($"{plan.Id}: applicable={applicable}, cache candidate={found != null}, required={required}, free={free}");
    Require(applicable && free >= required, "PC prerequisites not met");
}
Console.WriteLine("Read-only preflight. No registration, network download, elevation or installer execution.");
