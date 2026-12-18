"""Prepare only the disposable Debug copy. Never distribute the launcher's embedded credentials."""
import hashlib
from pathlib import Path
import re
import shutil
import sys
from xml.etree import ElementTree

TARGET = Path(__file__).resolve().parents[2] / "target"
NATIVE = TARGET.parent.parent / "uneekor-launcher" / "UneekorLauncher"

# The loopback simulator APIs validate inbound keys by digest. Outbound hardware/E6 credentials
# don't belong on a frontend PC. The account API uses the public setting from the local web project.
CERT = re.compile(r"private static byte\[\] _pfx\s*=\s*\{([^}]+)\};")
LOAD = re.compile(r'new X509Certificate2\(_pfx, "([^"]+)"\)')
KEYS = re.compile(r'switch \(apiKey\)\s*\{([^}]+)\}')
CASE = re.compile(r'case "([^"]+)":')
FIELDS = {
    "Network/WebApiNew.cs": ("RequestApiKey",),
    "Interface/WebApiClient.cs": ("ApiKey",),
    "Interface/AppClient/Client.cs": ("ApiKey",),
    "Interface/WebServerProxy.cs": ("SslCertificatePassword",),
    "Interface/ThirdPartyConnector/AppConnectors/AppConnectorE6Protocol.cs": ("mSecretKey",),
    "WebViewModule/Module/AppInterfaceClient.cs": ("authApiKey", "webApiKey"),
    "WebViewModule/ProtocolTestMessage.cs": ("AccessToken", "RefreshToken", "Password", "AccountUid"),
    "App.xaml.cs": ("Dsn",),
}
SERVICES = ["Interface/AppServer/" + name + ".cs" for name in
            ("WebApi", "WebAuthApi", "WebSimulatorApi", "WebSocket", "Auth")] + ["WebViewModule/WebViewStaticHost.cs"]


def sanitized(source):
    """Produce replacements and the byte strings that must be absent from the final assembly."""
    excluded = set()
    output = {}

    def exclude(value):
        if len(value) >= 16:
            excluded.update((value.encode(), value.encode("utf-16le")))

    for name, fields in FIELDS.items():
        text = (source / name).read_text(encoding="utf-8-sig")
        for field in fields:
            pattern = re.compile(r'(\b' + field + r'\s*=\s*)@?"([^"]*)"')
            if not pattern.search(text):
                raise ValueError(f"Review {name} before packaging")
            for match in pattern.finditer(text):
                exclude(match[2])
            value = ('(System.Environment.GetEnvironmentVariable("NEXT_PUBLIC_API_KEY") ?? "")'
                     if field == "RequestApiKey" else '""')
            text = pattern.sub(r'\1' + value, text)
        output[name] = text

    def digest(match):
        exclude(match[1])
        return 'case "' + hashlib.sha256(match[1].encode()).hexdigest().upper() + '":'

    for name in SERVICES:
        text = (source / name).read_text(encoding="utf-8-sig")
        if len(CERT.findall(text)) != 1 or len(LOAD.findall(text)) != 1:
            raise ValueError(f"Review certificate storage in {name}")
        raw = bytes(int(v, 16) for v in re.findall(r'0x([0-9a-fA-F]{2})', CERT.search(text)[1]))
        if len(raw) < 512:
            raise ValueError(f"Unexpected certificate encoding in {name}")
        excluded.add(raw[:128])
        exclude(LOAD.search(text)[1])
        text = LOAD.sub("FrontendCertificate.Local.Value", CERT.sub("", text))
        if name in SERVICES[:4]:
            match = KEYS.search(text)
            if not match or not CASE.search(match[1]):
                raise ValueError(f"Review API key validation in {name}")
            switch = ("switch (System.Convert.ToHexString(System.Security.Cryptography.SHA256.HashData("
                      "System.Text.Encoding.UTF8.GetBytes(apiKey))))\n{" + CASE.sub(digest, match[1]) + "}")
            text = text.replace(match[0], switch)
        output[name] = text
    return output, excluded


def prepare(stage, shared_pc=False):
    if stage.parent != TARGET or not re.fullmatch(r"pilot-[0-9a-f]{8}", stage.name):
        raise ValueError("Expected an isolated build under target")
    # Source generators can embed ProjectDir even with portable symbols turned off.
    (stage / "Directory.Build.targets").write_text("""
<Project>
  <Target Name="OmitLocalPaths" BeforeTargets="GenerateMSBuildEditorConfigFileCore">
    <ItemGroup><CompilerVisibleProperty Remove="ProjectDir" /></ItemGroup>
  </Target>
</Project>
""", encoding="utf-8")
    for helper in ("UneekorLauncherSettings", "UneekorLaunchMonitor"):
        folder = stage / helper
        shutil.copytree(NATIVE.parent / helper, folder, ignore=shutil.ignore_patterns("bin", "obj", "*.user"))
        csproj = folder / (helper + ".csproj")
        project = ElementTree.parse(csproj)
        if project.findall(".//Exec") or project.findall(".//Target"):
            raise ValueError(f"Review build events in {helper}")
        project.find(".//PackageReference[@Include='Sentry']").set("ExcludeAssets", "build;buildTransitive;analyzers")
        for ref in project.findall(".//ProjectReference"):
            name = Path(ref.get("Include")).stem
            if name not in ("LibSensorV", "LibSensorZ"):
                raise ValueError(f"Review project references in {helper}")
            ref.clear()
            ref.tag = "Reference"
            ref.set("Include", name)
            ElementTree.SubElement(ref, "HintPath").text = str(NATIVE.parent / "Build/Debug" / (name + ".dll"))
        project.write(csproj, encoding="utf-8")
        main = folder / "Program.cs"
        text, count = re.subn(r'o\.Dsn = "[^"]+";', 'o.Dsn = "";', main.read_text(encoding="utf-8-sig"))
        if count != 1:
            raise ValueError(f"Review diagnostics in {helper}")
        main.write_text(text, encoding="utf-8-sig")

    source = stage / "UneekorLauncher"
    changes, _ = sanitized(source)
    if shared_pc:
        # Only the disposable shared-PC build runs from the Agent at sign-in, without Start-Pilot.
        # It must not use a saved F5 pilot or require the static web update for the dev server.
        def replace_once(name, before, after):
            text = changes.get(name) or (source / name).read_text(encoding="utf-8-sig")
            if text.count(before) != 1:
                raise ValueError(f"Review shared-PC startup in {name}")
            changes[name] = text.replace(before, after)

        replace_once("Network/WebApiNew.cs", '(System.Environment.GetEnvironmentVariable("NEXT_PUBLIC_API_KEY") ?? "")',
                     "SharedPcTest.WebKey()")
        replace_once("App.xaml.cs", "SetAppUserModelId(App.AppUserModelID);",
                     "if (!SharedPcTest.Ready()) { Shutdown(2); return; }\n            SetAppUserModelId(App.AppUserModelID);")
        replace_once("Views/UpdateWindow.xaml.cs", "if (Link.LinkPilot.Current != null)", "if (Link.AgentPipe.Enabled)")
        shutil.copyfile(Path(__file__).with_name("SharedPcTest.cs"), source / "SharedPcTest.cs")
    for name, text in changes.items():
        (source / name).write_text(text, encoding="utf-8-sig")
    # Only for the launcher's own local services. Never add a root to the Windows trust store.
    (source / "FrontendCertificate.cs").write_text("""
using System;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

internal static class FrontendCertificate
{
    internal static readonly Lazy<X509Certificate2> Local = new(() =>
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var request = new CertificateRequest("CN=localhost", key, HashAlgorithmName.SHA256);
        return request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1), DateTimeOffset.UtcNow.AddDays(1));
    });
}
""", encoding="utf-8")


if __name__ == "__main__":
    prepare(Path(sys.argv[1]).resolve(), "--shared-pc" in sys.argv[2:])
