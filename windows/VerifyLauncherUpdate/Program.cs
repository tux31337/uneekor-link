using System.Runtime.Loader;
using System.Security.Principal;
using UneekorLauncher.Software.Updates;

using var identity = WindowsIdentity.GetCurrent();
if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
    throw new InvalidOperationException("Use a non-elevated terminal");
if (args is not ["--product-host"]) Console.WriteLine("WPF " + typeof(LauncherUpdate).Assembly.Location + " (non-elevated)");
try
{
    if (args is ["--downloads" or "--installed-catalog" or "--product-host" or "--queue"])
    {
        // LinkSession and LocalChecks share dependencies with the isolated launcher.
        var home = Environment.GetEnvironmentVariable("LINK_WPF_DIR");
        if (home == null || !Path.IsPathFullyQualified(home)) throw new ArgumentException("LINK_WPF_DIR");
        AssemblyLoadContext.Default.Resolving += (_, name) =>
        {
            var path = Path.Combine(home, name.Name + ".dll");
            return File.Exists(path) ? AssemblyLoadContext.Default.LoadFromAssemblyPath(path) : null;
        };
        if (args[0] == "--queue") await ProductTrialHost.CheckQueue();
        else if (args[0] == "--product-host") await ProductTrialHost.Run();
        else if (args[0] == "--installed-catalog") RefineChecks.InstalledCatalog();
        else
        {
            await ProductDownloads.Run();
            await RefineChecks.Run();
        }
    }
    else if (args is ["--refine-cache", var cache]) await RefineChecks.Cache(cache);
    else if (args is ["--view-cache", var view]) await RefineChecks.ViewCache(view);
    else if (args is ["--archive"]) Archive.Check();
    else if (args is ["--archive-trial"]) ArchiveTrial.Run();
    else if (args is ["--archive-interrupt", var trial]) ArchiveTrial.Interrupt(Guid.ParseExact(trial, "N"));
    else if (args is ["--remote-pair"])
    {
        RemotePairChecks.Run();
        RemotePairChecks.ReviewArchive();
    }
    else if (args is ["--setup-archive"]) Archive.CheckSetup();
    else if (args is ["--setup-trial"])
    {
        await SetupChecks.Run();
        SetupEngineChecks.Run();
    }
    else if (args is ["--setup-kill-at", var setupId, var point] &&
        point is "prepared" or "applying" or "published" or "registered" or "restored" or "recorded")
        SetupEngineChecks.Interrupt(Guid.ParseExact(setupId, "N"), point);
    else if (args is ["--kill-at", var id, var phase] &&
        phase is "prepared" or "applying" or "replaced" or "registered" or "restored" or "recorded" or "hive")
        new Fixture(Guid.ParseExact(id, "N"), create: false).Interrupt(phase);
    else if (args is []) Checks.Run();
    else throw new ArgumentException();
}
catch (Exception error)
{
    Console.Error.WriteLine(error);
    Environment.ExitCode = 1;
}
