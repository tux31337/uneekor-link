using System.Diagnostics;
using System.Globalization;
using System.Text.Json;

try
{
    if (args is ["--self-test"]) return Checks.Run();
    if (args is ["--build"])
    {
        Console.WriteLine(JsonSerializer.Serialize(LauncherBuild.Read()));
        return 0;
    }
    if (args is ["--logs", var date] &&
        DateOnly.TryParseExact(date, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
    {
        var directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "UneekorLauncher");
        var files = 0;
        var events = 0;
        foreach (var path in Directory.EnumerateFiles(directory, $"Log_{date}*.txt").Order())
        {
            var name = Path.GetFileNameWithoutExtension(path);
            if (name.Length != 21 || !name[4..].All(char.IsAsciiDigit)) continue;
            files++;
            using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var reader = new StreamReader(file);
            // A launcher restart invalidates all client associations, even on the same PC.
            var log = new LauncherLog();
            while (reader.ReadLine() is { } line)
            {
                if (log.Read(line) is not { } entry) continue;
                Console.WriteLine(JsonSerializer.Serialize(new { log = files, entry }));
                events++;
            }
        }
        Console.WriteLine(JsonSerializer.Serialize(new { files, events }));
        return files == 0 ? 1 : 0;
    }

    var seconds = 0;
    if (args.Length != 0 && (args is not ["--watch", var value] ||
        !int.TryParse(value, out seconds) || seconds is < 1 or > 3600))
    {
        Console.Error.WriteLine("VerifyGames [--build | --watch 1..3600 | --logs yyyyMMdd (UTC) | --self-test]");
        return 2;
    }

    var probe = new WindowsProbe();
    var timer = Stopwatch.StartNew();
    string? last = null;
    while (true)
    {
        var current = JsonSerializer.Serialize(probe.Read());
        var done = timer.Elapsed.TotalSeconds >= seconds;
        if (current != last || done) Console.WriteLine($"{DateTime.UtcNow:O} {current}");
        if (done) return 0;
        last = current;
        Thread.Sleep(1000);
    }
}
catch (Exception error)
{
    // System exception messages can include user paths or raw input.
    Console.Error.WriteLine($"Observation incomplete ({error.GetType().Name})");
    return 1;
}
