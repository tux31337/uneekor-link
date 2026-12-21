using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using UneekorLauncher.Link;

// Only the temporary profile's registered PC may fence its own command connection.
// The deployment feed never receives the PC credential or the reservation.
internal sealed class CommandReservation(string folder, Uri origin, string ca, Guid? device)
{
    private sealed record Ticket(Guid session_id, Guid attempt_id);
    private sealed record Reply(Ticket? ticket, long ttl_ms, string? error);

    private Ticket? ticket;
    private readonly Stopwatch elapsed = new();
    private long lifetime;

    internal string? Check(UpdatePoint point)
    {
        if (device == null) return "RegistrationBusy";
        var operation = point switch
        {
            UpdatePoint.Checking => "reserve",
            UpdatePoint.Prepared => "check",
            UpdatePoint.Stopped => "stopped",
            _ => throw new ArgumentOutOfRangeException(nameof(point))
        };
        if (point == UpdatePoint.Checking) elapsed.Start();
        else if (ticket == null || elapsed.ElapsedMilliseconds >= lifetime) return "ReservationExpired";

        var blocked = Send(operation);
        if (blocked != null) return blocked;
        // The server can have stored Finished while ResultAck is still in flight.
        try
        {
            var journal = Path.Combine(folder, device.Value.ToString("D"));
            if (Directory.EnumerateFiles(journal, "*.pending*").Any()) return "PendingResult";
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return "JournalUnavailable"; }
        return elapsed.ElapsedMilliseconds < lifetime ? null : "ReservationExpired";
    }

    internal void Release()
    {
        // Never retry release with another ticket. A missed release expires on the server.
        if (ticket != null) Send("release");
    }

    private string? Send(string operation)
    {
        try
        {
            return Request(operation).GetAwaiter().GetResult();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException
            or InvalidDataException or JsonException or HttpRequestException or OperationCanceledException)
        {
            return "ReservationUnavailable";
        }
    }

    private async Task<string?> Request(string operation)
    {
        using var root = X509Certificate2.CreateFromPem(File.ReadAllText(ca));
        using var http = new HttpClient(InstallationCheck.LoopbackHandler(root)) {
            BaseAddress = origin, Timeout = TimeSpan.FromSeconds(3), MaxResponseContentBufferSize = 4096
        };
        var secret = PcCredential.Read(Path.Combine(folder, PcCredential.Active), PcCredential.Scope(origin));
        http.DefaultRequestHeaders.Authorization = new("Bearer", secret);
        using var response = await http.PostAsJsonAsync("v1/pc/update-trial", new { device_id = device, operation, ticket });
        if (response.StatusCode == HttpStatusCode.NotFound) return "ReservationUnsupported";
        var reply = await response.Content.ReadFromJsonAsync<Reply>();
        if (response.StatusCode == HttpStatusCode.Conflict) return reply?.error switch
        {
            "command_in_progress" => "Command",
            "registration_changed" => "RegistrationBusy",
            _ => "ReservationChanged"
        };
        if (response.StatusCode != HttpStatusCode.OK || reply?.ticket == null ||
            reply.ticket.session_id == Guid.Empty || reply.ticket.attempt_id == Guid.Empty ||
            reply.ttl_ms <= 0 || (ticket != null && (ticket != reply.ticket || lifetime != reply.ttl_ms)))
            return "ReservationUnavailable";
        ticket = reply.ticket;
        lifetime = reply.ttl_ms;
        return null;
    }
}
