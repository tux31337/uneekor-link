using Uneekor.Link;

var token = Environment.GetEnvironmentVariable("LINK_AGENT_TOKEN");
if (string.IsNullOrWhiteSpace(token)) throw new ArgumentException("Set LINK_AGENT_TOKEN");
var origin = Environment.GetEnvironmentVariable("LINK_ORIGIN")
    ?? "http://127.0.0.1:" + ushort.Parse(Environment.GetEnvironmentVariable("LINK_PORT") ?? "8787");
var device = Environment.GetEnvironmentVariable("LINK_DEVICE_ID");
var id = device is null && new Uri(origin).Host == "127.0.0.1" ? "dev-pc"
    : Guid.Parse(device ?? throw new ArgumentException("Set LINK_DEVICE_ID")).ToString("D");
var directory = Path.Combine(Environment.GetEnvironmentVariable("LINK_JOURNAL_DIR") ?? "state/launcher", id);

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
try
{
    await new LinkClient(OpenWindowAsync).RunAsync(new Uri(origin), token, directory, stop.Token);
}
catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
catch (UnauthorizedAccessException e)
{
    Console.Error.WriteLine(e.Message);
    return 1;
}
return 0;

static Task<WindowResult> OpenWindowAsync(Func<bool> canStart, CancellationToken stop)
{
    // Replace with the launcher's shared UI service. Check canStart again on the dispatcher
    // immediately before changing the window. This console has no window or occupancy signal.
    stop.ThrowIfCancellationRequested();
    Console.WriteLine("Received launcher.open");
    return Task.FromResult(new WindowResult(canStart() ? "occupancy_unknown" : "start_deadline_elapsed"));
}
