namespace Link025.Approval;

// Exercise installer choices without creating a persistent Windows task.
// Missing/foreign entries are distinct from a damaged entry owned by this install.
internal enum Registration { Absent, Enabled, Disabled, Damaged, Foreign }
internal enum Change { Install, Update, Enable, Disable, Repair, Remove }
internal enum Operation { Keep, Register, Disable, Restore, Remove, Block }

internal static class SetupPolicy
{
    internal static Operation Plan(Registration state, Change change, bool sameUser, bool consent)
    {
        if (!sameUser || state == Registration.Foreign) return Operation.Block;
        if (change == Change.Remove) return state == Registration.Absent ? Operation.Keep : Operation.Remove;
        if (change == Change.Disable) return state switch {
            Registration.Enabled => Operation.Disable,
            Registration.Damaged => Operation.Block,
            _ => Operation.Keep
        };
        if (state == Registration.Damaged)
            return change == Change.Repair && consent ? Operation.Restore : Operation.Block;
        if (change == Change.Update || state == Registration.Enabled) return Operation.Keep;
        if (change == Change.Install && state == Registration.Disabled) return Operation.Keep;
        if (!consent) return Operation.Keep;
        return state == Registration.Disabled ? Operation.Restore : Operation.Register;
    }
}
