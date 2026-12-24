#nullable enable
using System;

namespace UneekorLauncher.Link.GameUpdates;

internal sealed partial class GameUpdateJob
{
    internal StagingPlan? Plan { get; init; }
}

// Only the offer crosses the pipe. File identities remain in the per-user protected journal.
internal sealed record StagingPlan(string Id, string From, string Version, Uri Image, Uri? Payload,
    DownloadFile Installer, DownloadFile? Data)
{
    internal UpdateRelease Target => new(Id, From, Version, Installer.Size, Data?.Size ?? 0, Id.Split('-')[0]);
}

internal sealed record DownloadOffer(string product, string state, string? release_id = null, string? version = null);
internal sealed record DownloadChoice(DownloadOffer Offer, StagingPlan? Plan = null);
