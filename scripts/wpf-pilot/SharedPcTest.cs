using System;
using System.IO;
using System.Text.RegularExpressions;
using UneekorLauncher.Link;

// Compiled only in the isolated shared-PC Debug kit. The Agent never needs an account API key.
internal static class SharedPcTest
{
    internal static string WebKey()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "..", "..", "uneekor-launcher-web", ".env");
        foreach (var line in File.ReadLines(path))
        {
            var match = Regex.Match(line, @"^\s*NEXT_PUBLIC_API_KEY\s*=\s*(['""]?)([A-Za-z0-9_.=+/-]+)\1\s*(?:#.*)?$");
            if (match.Success) return match.Groups[2].Value;
        }
        return "";
    }

    internal static bool Ready()
    {
        try
        {
            return Environment.GetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG") == null &&
                string.Equals(AgentPipe.Load().Launcher, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase) &&
                UneekorLauncher.Network.WebApiNew.RequestApiKey.Length > 0;
        }
        catch (Exception) { return false; }
    }
}
