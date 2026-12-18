using System.Reflection;
using System.Text.Json;
using Model = UneekorLauncher.Software.Define.SoftwareModel;
using Payload = UneekorLauncher.Interface.AppInterface.Protocol.Payload;
using Ws = UneekorLauncher.Interface.AppServer.WebSocket;

// Run in a fresh process, without a launcher, a listener or a real game client.
internal static class GameReplies
{
    internal static async Task<int> Measure()
    {
        const BindingFlags flags = BindingFlags.NonPublic | BindingFlags.Static;
        var responses = (List<Payload.Response>)typeof(Ws).GetField("_responseList", flags)!.GetValue(null)!;
        var clients = (System.Collections.IList)typeof(Ws).GetField("clients", flags)!.GetValue(null)!;
        if (clients.Count != 0 || responses.Count != 0) return 1;

        var socket = DispatchProxy.Create<Fleck.IWebSocketConnection, Fixture>();
        var fixture = (Fixture)socket;
        var client = Activator.CreateInstance(typeof(Ws).GetNestedType("Client", BindingFlags.NonPublic)!, socket, Model.Gameday);
        clients.Add(client);
        var distinguishesReplies = true;
        foreach (var trial in new[] { "accepted", "rejected", "wrong_method", "wrong_id", "no_reply" })
        {
            var calls = 0;
            fixture.Receive = json =>
            {
                using var document = JsonDocument.Parse(json);
                var sent = document.RootElement;
                if (sent.GetProperty("target").GetString() != "app/gameday" ||
                    sent.GetProperty("method").GetString() != "command" ||
                    sent.GetProperty("params").GetProperty("command").GetString() != "app_exit") return;
                var id = sent.GetProperty("id").GetString();
                if (!Guid.TryParse(id, out _)) return;
                calls++;
                if (trial == "no_reply") return;
                responses.Add(new Payload.Response
                {
                    Source = "app",
                    Id = trial == "wrong_id" ? Guid.NewGuid().ToString() : id,
                    Method = trial == "wrong_method" ? "app_info" : "command",
                    Success = trial != "rejected"
                });
            };
            var result = await Ws.SendRequest(Model.Gameday, new Payload.Request
            {
                Target = "app/gameday", Method = "command", Params = new Payload.RequestParams.CommandAppExit()
            }).WaitAsync(TimeSpan.FromSeconds(12));
            if (calls != 1) return 1;
            Console.WriteLine($"fixture={trial} SendRequest={result}");
            distinguishesReplies &= result == (trial == "accepted");
            responses.Clear();
        }
        // Even a correctly matched acceptance is not a save or an exit completion.
        Console.WriteLine($"distinguishes_replies={distinguishesReplies}");
        return distinguishesReplies ? 0 : 3;
    }

    public class Fixture : DispatchProxy
    {
        private readonly Guid id = Guid.NewGuid();
        private object? info;
        internal Action<string>? Receive { get; set; }

        protected override object Invoke(MethodInfo? method, object?[]? args)
        {
            switch (method?.Name)
            {
                case "get_IsAvailable": return true;
                case "get_ConnectionInfo": return info ??= Create(method.ReturnType, typeof(Fixture));
                case "get_Id": return id;
                case "Send":
                    Receive!((string)args![0]!);
                    return Task.CompletedTask;
                default: throw new NotSupportedException();
            }
        }
    }
}
