using System;
using System.Security.Principal;

namespace Link025.Approval;

internal static class SetupChecks
{
    internal static void Verify()
    {
        int count = 0;
        void Expect(Registration state, Change change, Operation expected, bool same = true, bool consent = true)
        {
            Program.Require(SetupPolicy.Plan(state, change, same, consent) == expected, $"Unexpected {state} {change}");
            count++;
        }
        foreach (Change action in Enum.GetValues(typeof(Change)))
        {
            Expect(Registration.Foreign, action, Operation.Block);
            Expect(Registration.Enabled, action, Operation.Block, same: false);
        }
        Expect(Registration.Absent, Change.Install, Operation.Keep, consent: false);
        Expect(Registration.Absent, Change.Install, Operation.Block, same: false);
        Expect(Registration.Absent, Change.Install, Operation.Register);
        Expect(Registration.Enabled, Change.Install, Operation.Keep);
        Expect(Registration.Disabled, Change.Install, Operation.Keep);
        Expect(Registration.Absent, Change.Update, Operation.Keep);
        Expect(Registration.Disabled, Change.Update, Operation.Keep);
        Expect(Registration.Enabled, Change.Update, Operation.Keep);
        Expect(Registration.Enabled, Change.Disable, Operation.Disable);
        Expect(Registration.Disabled, Change.Enable, Operation.Restore);
        Expect(Registration.Disabled, Change.Enable, Operation.Keep, consent: false);
        Expect(Registration.Absent, Change.Enable, Operation.Register);
        Expect(Registration.Damaged, Change.Enable, Operation.Block);
        Expect(Registration.Damaged, Change.Repair, Operation.Block, consent: false);
        Expect(Registration.Damaged, Change.Repair, Operation.Restore);
        Expect(Registration.Enabled, Change.Remove, Operation.Remove);
        Expect(Registration.Absent, Change.Remove, Operation.Keep);
        Console.WriteLine($"PASS {count} installer policy checks");
        using var identity = WindowsIdentity.GetCurrent();
        var task = new GameDayTask(Guid.NewGuid(), identity.User, new string('A', 64));
        task.ValidateDefinition();
        task.CheckLifecycle();
        Console.WriteLine("PASS per-user on-demand task XML, enabled/disabled roundtrip and ownership checks, no registration");
    }
}
