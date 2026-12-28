#nullable enable
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace UneekorLauncher.Link.GameUpdates;

// The desktop, dispatcher and worker read the same protected receipts. Only
// the worker reserves a slot, with CreateNew after the new job's final grant.
internal static class InstallClaims
{
    internal static string? Next(InstallProduct product, Guid? job = null) => product switch {
        InstallProduct.View => NextSetup(ViewPackage.Claim, job),
        InstallProduct.GameDay => NextSetup(GameDayPackage.Claim, job),
        // A failed or interrupted AIMY run blocks both actions on the same tree.
        InstallProduct.AimySetup or InstallProduct.AimyUpdate when AimyPackage.CanRegister(product) =>
            NextSetup(AimyPackage.Claim, job),
        // The existing update receipt is slot zero. Only a confirmed success
        // permits a new, independently authorized setup after removal.
        InstallProduct.RefineSetup => NextSetup(RefinePackage.Claim, job),
        InstallProduct.RefinePlus when !File.Exists(RefinePackage.Claim) => RefinePackage.Claim,
        _ => null
    };

    internal static string? NextSetup(string first, Guid? job)
    {
        if (job == Guid.Empty) return null;
        try
        {
            var root = Path.GetDirectoryName(first)!;
            RefinePackage.Plain(root);
            // Slot zero is the original 3.0.4 marker. Never remove or rewrite
            // a past result, including after a manual uninstall.
            var files = Directory.GetFileSystemEntries(root, Path.GetFileName(first) + "*");
            Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            string Slot(int index) => index == 0 ? first : first + "." + index.ToString("D6", CultureInfo.InvariantCulture);
            var seen = new HashSet<Guid>();
            for (int index = 0; index < files.Length; index++)
            {
                string path = files[index];
                if (!string.Equals(path, Slot(index), StringComparison.OrdinalIgnoreCase)) return null;
                RefinePackage.Plain(path);
                using var input = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                if (input.Length is <= 16 or > 2048) return null;
                var marker = new byte[16];
                input.ReadExactly(marker);
                var previous = new Guid(marker);
                if (previous == Guid.Empty || previous == job || !seen.Add(previous)) return null;
                using var receipt = JsonDocument.Parse(input);
                var result = receipt.RootElement;
                if (result.EnumerateObject().Count() != 6 ||
                    result.GetProperty("id").GetGuid() != previous ||
                    result.GetProperty("installed").ValueKind != JsonValueKind.True ||
                    result.GetProperty("exit").GetInt32() != 0 ||
                    result.GetProperty("pid").GetInt32() <= 0 ||
                    result.GetProperty("end").GetDateTimeOffset() < result.GetProperty("start").GetDateTimeOffset())
                    return null;
            }
            return Slot(files.Length);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidDataException or
            JsonException or InvalidOperationException or KeyNotFoundException or FormatException)
        {
            return null;
        }
    }
}
