using System;
using System.Text.Json.Serialization;

namespace UneekorLauncher.Link;

internal enum LinkAction { Open, Minimize, Maximize, LauncherStatus, DeviceStatus, GamedayStatus, GamedayStart, Exit, SoftwareStatus, ViewStart, RefinePlusStart, AimyStart, GameDownload }

internal static class GameActions
{
    internal static string? Product(this LinkAction action) => action switch
    {
        LinkAction.GamedayStart => "gameday",
        LinkAction.ViewStart => "view",
        LinkAction.RefinePlusStart => "refine_plus",
        LinkAction.AimyStart => "aimy",
        _ => null
    };
}

internal sealed record SoftwareProduct(string product, string license, string state, string? reason);
internal sealed record SoftwareRequest(Guid CommandId, Guid Revision, string RequesterTag)
{
    internal bool Matches(string uid)
    {
        if (string.IsNullOrWhiteSpace(uid)) return false;
        var data = System.Text.Encoding.UTF8.GetBytes($"{CommandId:D}\naccount:{uid}");
        return string.Equals(RequesterTag, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(data)),
            StringComparison.OrdinalIgnoreCase);
    }
}

internal sealed record WindowResult(string kind,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? observed_at_ms = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? instance = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? software_revision = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] SoftwareProduct[]? products = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool game_start = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? reason = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] System.Text.Json.JsonElement? download = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] System.Text.Json.JsonElement? management = null);
