using System.Text.RegularExpressions;

// Only fixed labels leave this parser. WPF logs can include launch arguments and credentials.
internal sealed class LauncherLog
{
    internal record Entry(string Utc, string Product, int? Connection, string Signal);
    private record Client(string Product, int Number, HashSet<Guid> Commands);
    private readonly Dictionary<Guid, Client> clients = new();
    private int nextConnection;

    private static readonly Regex Prefix = new(
        @"^(\d{4}-\d{2}-\d{2} \d\d:\d\d:\d\d)Z(?: (\d{3}))? \[(?:INF|DBG|WRN|ERR)\] \[(WS:AppServer|ThirdParty:GSPro)\] ");
    private static readonly Regex SocketEvent = new(
        @"^(Connected|Disconnected|Received|Request sent|Response received) client=([0-9a-fA-F-]{36})(?:, | |$)");
    private static readonly Regex Message = new(
        @"^id=""?([^,""]{1,128})""?, method=""?([a-z_]{1,48})""?(?:, | |$)");

    internal Entry? Read(string line)
    {
        var prefix = Prefix.Match(line);
        if (!prefix.Success) return null;
        var utc = prefix.Groups[1].Value.Replace(' ', 'T') + (prefix.Groups[2].Success ? "." + prefix.Groups[2].Value : "") + "Z";
        var text = line[prefix.Length..];
        if (prefix.Groups[3].Value == "ThirdParty:GSPro")
        {
            var signal = text.Split(" (at ", 2)[0] switch
            {
                var s when s.StartsWith("Initializing ") => "connector_init",
                var s when s.StartsWith("Waiting for launch monitor ") => "monitor_wait",
                "App lookup found=True" => "connector_window_found",
                "App lookup found=False" => "connector_window_missing",
                "Connection result connected=True" => "tcp_connected",
                "Connection result connected=False" or "Connection result connected=null" => "tcp_failed",
                var s when s.StartsWith("Player state updated ") => "player_update",
                "Quit requested" => "connector_quit_requested",
                "Disconnecting" => "connector_disconnecting",
                _ => null
            };
            return signal == null ? null : new(utc, "GSPro", null, signal);
        }

        var socket = SocketEvent.Match(text);
        if (!socket.Success || !Guid.TryParseExact(socket.Groups[2].Value, "D", out var id)) return null;
        var action = socket.Groups[1].Value;
        var fields = text[socket.Length..];
        if (action == "Connected")
        {
            var product = fields.Split(' ', 2)[0] switch
            {
                "software=Gameday" => "GameDay",
                "software=View" => "VIEW",
                "software=Aimy" => "AIMY",
                "software=Refine" => "Refine",
                "software=RefinePlus" => "Refine+",
                _ => "other"
            };
            clients[id] = new(product, ++nextConnection, []);
            return new(utc, product, nextConnection, "socket_connected");
        }
        if (!clients.TryGetValue(id, out var client)) return null;
        Entry Event(string signal) => new(utc, client.Product, client.Number, signal);
        if (action == "Disconnected")
        {
            clients.Remove(id);
            return Event("socket_disconnected");
        }
        // Another connection can occupy the bay even if it has not subscribed to shots.
        if (client.Product == "other") return null;
        var message = Message.Match(fields);
        if (!message.Success) return null;
        var method = message.Groups[2].Value;
        if (action == "Received")
        {
            return method switch
            {
                "app_info" or "app_info_refresh" or "subscribe" or "unsubscribe" or "report_activity"
                    or "report_activity_start" or "report_activity_menu" or "report_activity_exit" => Event(method),
                _ => null
            };
        }
        // The log names the method "command" without its parameters. It cannot identify app_exit.
        if (method != "command" || !Guid.TryParseExact(message.Groups[1].Value, "D", out var request)) return null;
        if (action == "Request sent")
        {
            client.Commands.Add(request);
            return Event("command_sent");
        }
        if (!client.Commands.Remove(request)) return null;
        return fields[message.Length..].Split(' ', 2)[0] switch
        {
            "success=True" => Event("command_response_true"),
            "success=False" => Event("command_response_false"),
            _ => null
        };
    }
}
