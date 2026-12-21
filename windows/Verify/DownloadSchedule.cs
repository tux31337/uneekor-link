using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;

// The trial serializes connectivity changes and timer ticks under the profile's updater.lock.
internal sealed class DownloadSchedule(AgentDownload download, TimeProvider clock)
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan[] Delays = [TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(5), PollInterval];
    private DateTimeOffset nextPoll;
    private DateTimeOffset? retryAt;
    private int delayIndex;
    private bool connected;
    private long? rejected;

    internal async Task<string> Tick(bool online)
    {
        var now = clock.GetUtcNow();
        var restored = !connected && online;
        connected = online;
        if (!online) return "Offline";
        if (restored || now >= nextPoll) nextPoll = now + PollInterval;
        else if (retryAt == null || now < retryAt) return "Idle";

        // Always authenticate the current policy before resuming. An independent 15-minute
        // poll must neither shorten the delay nor postpone a retry already scheduled.
        long? accepted = null;
        try
        {
            var status = await download.Stage(sequence =>
            {
                accepted = sequence;
                return sequence != rejected && (retryAt == null || now >= retryAt);
            });
            // Only a poll for the same pending transfer may keep its retry timer.
            if (status != DownloadStatus.PolicyOnly || accepted == rejected) ResetRetry();
            return status.ToString();
        }
        catch (Exception e) when (Transient(e))
        {
            if (retryAt == null || retryAt <= now)
            {
                retryAt = now + Delays[delayIndex];
                delayIndex = Math.Min(delayIndex + 1, Delays.Length - 1);
            }
            return "Interrupted";
        }
        catch (Exception e) when (e is InvalidDataException or HttpRequestException or IOException
            or CryptographicException or UnauthorizedAccessException)
        {
            // Keep polling, but never fetch a rejected candidate again on the same signed policy.
            if (accepted != null) rejected = accepted;
            ResetRetry();
            return e is InvalidDataException ? e.Message : "Rejected";
        }
    }

    private void ResetRetry()
    {
        retryAt = null;
        delayIndex = 0;
    }

    private static bool Transient(Exception e) => e switch
    {
        OperationCanceledException => true, // Stage owns the transfer deadline.
        HttpIOException io => io.HttpRequestError is HttpRequestError.ResponseEnded or HttpRequestError.ConnectionError,
        IOException { InnerException: SocketException } => true,
        HttpRequestException { StatusCode: { } status } => status is HttpStatusCode.RequestTimeout
            or HttpStatusCode.TooManyRequests or HttpStatusCode.InternalServerError or HttpStatusCode.BadGateway
            or HttpStatusCode.ServiceUnavailable or HttpStatusCode.GatewayTimeout,
        HttpRequestException http => http.HttpRequestError is HttpRequestError.NameResolutionError
            or HttpRequestError.ConnectionError or HttpRequestError.ResponseEnded,
        _ => false
    };
}
