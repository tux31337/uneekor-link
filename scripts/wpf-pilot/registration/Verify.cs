using System;
using System.ComponentModel;
using System.Threading.Tasks;
using UneekorLauncher.Views;
using State = UneekorLauncher.Views.RegistrationFlow.State;
using Outcome = UneekorLauncher.Views.RegistrationFlow.Outcome;

// All install callbacks are fakes. Only the final local service lookup uses the SCM.
internal static class Verify
{
    private static int checks;

    private static void Check(bool ok, string name)
    {
        if (!ok) throw new Exception(name);
        checks++;
    }

    private static async Task Run(State first, State beforeInstall, State afterInstall,
        bool consent, int exit, Outcome expected, int prompts, int installs)
    {
        var flow = new RegistrationFlow();
        int reads = 0, promptsSeen = 0, starts = 0;
        State Read() => new[] {first, beforeInstall, afterInstall}[reads++];
        bool Confirm() { promptsSeen++; return consent; }
        Task<int> Install()
        {
            starts++;
            if (exit == 1223) throw new Win32Exception(exit);
            return Task.FromResult(exit);
        }
        var result = await flow.CheckAsync(Read, Confirm, Install);
        Check(result == expected, expected.ToString());
        Check(await flow.CheckAsync(Read, Confirm, Install) == Outcome.AlreadyChecked, "no repeated prompt");
        Check(promptsSeen == prompts && starts == installs, "call counts " + expected);
    }

    internal static async Task Main()
    {
        const State missing = State.Missing, ok = State.Registered, conflict = State.Conflict;
        await Run(missing, missing, ok, true, 0, Outcome.Installed, 1, 1);
        await Run(ok, ok, ok, true, 0, Outcome.AlreadyRegistered, 0, 0);
        await Run(conflict, missing, ok, true, 0, Outcome.Conflict, 0, 0);
        await Run(missing, missing, ok, false, 0, Outcome.Skipped, 1, 0);
        await Run(missing, missing, ok, true, 1223, Outcome.Canceled, 1, 1);
        await Run(missing, missing, ok, true, 2, Outcome.Canceled, 1, 1);
        await Run(missing, missing, ok, true, 5, Outcome.Failed, 1, 1);
        await Run(missing, missing, missing, true, 0, Outcome.Failed, 1, 1);
        await Run(missing, missing, conflict, true, 0, Outcome.Failed, 1, 1);
        await Run(missing, ok, ok, true, 0, Outcome.AlreadyRegistered, 1, 0);
        await Run(missing, conflict, ok, true, 0, Outcome.Conflict, 1, 0);
        try
        {
            await new RegistrationFlow().CheckAsync(() => throw new UnauthorizedAccessException(),
                () => throw new Exception("must not prompt"), () => throw new Exception("must not start"));
            throw new Exception("Access failure ignored");
        }
        catch (UnauthorizedAccessException) { checks++; }
        var local = RegistrationFlow.Read(() => true);
        Console.WriteLine($"Passed {checks} registration checks. Local SCM lookup: {local}. No installer executed.");
    }
}
