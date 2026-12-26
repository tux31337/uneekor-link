using System;
using System.Text.Json.Serialization;

namespace UneekorLauncher.Link;

internal enum LinkAction { Open, Minimize, Maximize, LauncherStatus, DeviceStatus, GamedayStatus, GamedayStart, Exit, SoftwareStatus, ViewStart, RefinePlusStart, AimyStart, GameDownload, GamedayStop, ViewStop, RefinePlusStop, AimyStop }

internal static class GameActions
{
    internal static bool IsStop(this LinkAction action) =>
        action is LinkAction.GamedayStop or LinkAction.ViewStop or LinkAction.RefinePlusStop or LinkAction.AimyStop;

    internal static string? Product(this LinkAction action) => action switch
    {
        LinkAction.GamedayStart or LinkAction.GamedayStop => "gameday",
        LinkAction.ViewStart or LinkAction.ViewStop => "view",
        LinkAction.RefinePlusStart or LinkAction.RefinePlusStop => "refine_plus",
        LinkAction.AimyStart or LinkAction.AimyStop => "aimy",
        _ => null
    };
}

internal sealed record SoftwareProduct(string product, string license, string state, string? reason);
internal sealed record GameControlPermit(int version, Guid device_id, Guid instance, Guid login,
    string account_tag, Guid grant_id, string action);

internal sealed record SoftwareRequest(Guid CommandId, Guid Revision, string RequesterTag, bool IncludeOccupancy = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] GameControlPermit? GameControl = null)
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
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] System.Text.Json.JsonElement? management = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool game_stop = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] System.Text.Json.JsonElement? occupancy = null);
