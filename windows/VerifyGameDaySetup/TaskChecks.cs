using System;
using System.IO;

namespace Link025.Approval;

internal sealed partial class GameDayTask
{
    // Keep Windows' real task XML parser. Only the storage and Run call are
    // replaced, so the verifier cannot create, remove or start a system task.
    private sealed class MemoryFolder(GameDayTask owner)
    {
        internal dynamic Definition { get; private set; }
        internal bool Enabled { get => Definition.Settings.Enabled; set => Definition.Settings.Enabled = value; }
        internal int State => Running ? 4 : Enabled ? 3 : 1;
        internal bool Running, DamageOnSave;
        internal int Writes, Starts;
        private string acl;

        public MemoryFolder GetTask(string name) => name == owner.Name && Definition != null
            ? this : throw new FileNotFoundException();
        public string GetSecurityDescriptor(int mask) => mask == 5 ? acl : throw new ArgumentException();
        public void DeleteTask(string name, int flags)
        {
            Program.Require(GetTask(name) == this && flags == 0, "Wrong removal");
            Definition = null;
        }
        public void RegisterTaskDefinition(string name, dynamic task, int flags, string account,
            object password, int logon, string descriptor)
        {
            int expected = (Definition == null ? Create : Update) | NoPrincipalAce;
            Program.Require(name == owner.Name && account == owner.user.Value && flags == expected &&
                logon == Interactive && password == null && descriptor == owner.Descriptor, "Wrong task operation");
            Definition = owner.service.NewTask(0);
            Definition.XmlText = task.XmlText;
            acl = descriptor;
            if (DamageOnSave) Definition.Actions.Item(1).Arguments = "unexpected";
            ++Writes;
        }
        public object Run(object args)
        {
            Program.Require(args == null && State == 3, "Unexpected task arguments or state");
            ++Starts;
            return new { InstanceGuid = Guid.NewGuid().ToString() };
        }
    }

    // Only the loopback verifier receives jobs here. Use the same state and
    // demand checks as the installer, with no access to a real registered task.
    internal void VerifyRequests(UpdateRequests requests, int count)
    {
        var store = new MemoryFolder(this);
        Program.Require(ApplyTo(store, () => Stream.Null, Change.Install, true) == Operation.Register,
            "Missing trial task");
        for (int i = 0; i < count; i++)
        {
            requests.Receive();
            requests.Reply(RequestFrom(store));
        }
        Program.Require(store.Starts == count && ApplyTo(store, () => Stream.Null, Change.Remove, false) == Operation.Remove,
            "Unexpected trial task count");
        Console.WriteLine($"PASS {count} isolated task requests, no Windows registration");
    }

    internal void CheckLifecycle()
    {
        var store = new MemoryFolder(this);
        Operation Do(Change change, bool consent = true) => ApplyTo(store, () => Stream.Null, change, consent);
        void Check(bool ok) => Program.Require(ok, "Unexpected managed task operation");
        void Denied()
        {
            int count = store.Starts;
            try { RequestFrom(store); }
            catch (InvalidOperationException) when (store.Starts == count) { return; }
            throw new InvalidDataException("Task started without permission");
        }
        Check(Apply(Change.Install, true) == Operation.Block);
        Check(Do(Change.Install, false) == Operation.Keep);
        Denied();
        store.DamageOnSave = true;
        try { Do(Change.Install); throw new InvalidOperationException("Bad readback accepted"); }
        catch (InvalidDataException) { Check(store.Definition == null); }
        store.DamageOnSave = false;
        Check(Do(Change.Install) == Operation.Register);
        Check(Do(Change.Install) == Operation.Keep && Do(Change.Update) == Operation.Keep && store.Writes == 2);
        Check(RequestFrom(store) != Guid.Empty && store.Starts == 1);
        store.Running = true;
        Check(Do(Change.Remove) == Operation.Block);
        Denied();
        store.Running = false;
        Check(Do(Change.Disable) == Operation.Disable && Do(Change.Update) == Operation.Keep);
        Denied();
        store.Definition.Triggers.Create(9);
        Check(Do(Change.Repair, false) == Operation.Block);
        Check(Do(Change.Repair) == Operation.Restore && !store.Enabled);
        Denied();
        Check(Do(Change.Enable) == Operation.Restore);
        store.Definition.Actions.Item(1).Arguments = "wrong";
        Denied();
        Check(Do(Change.Repair) == Operation.Restore && store.Enabled);
        store.Definition.RegistrationInfo.Source = "other";
        Check(Do(Change.Remove) == Operation.Block && Do(Change.Repair) == Operation.Block);
        Denied();
        store.Definition.RegistrationInfo.Source = source;
        Check(Do(Change.Remove) == Operation.Remove && Do(Change.Remove) == Operation.Keep);
        Denied();
        Check(store.Starts == 1);
        Console.WriteLine("PASS task install, rollback, update, disable, repair, removal and demand in isolated storage");
    }

    internal void ValidateDefinition()
    {
        if (!CurrentUser(false)) throw new UnauthorizedAccessException();
        void Expect(object task, string acl, Registration expected)
        {
            if (Inspect(task, acl) != expected) throw new InvalidDataException("Unexpected task state " + expected);
        }
        foreach (bool enabled in new[] { true, false })
        {
            dynamic definition = Definition(enabled);
            folder.RegisterTaskDefinition(Name, definition, ValidateOnly, user.Value, null, Interactive, Descriptor);
            dynamic copy = service.NewTask(0);
            copy.XmlText = definition.XmlText;
            Expect(copy, Descriptor, enabled ? Registration.Enabled : Registration.Disabled);
            Expect(copy, Descriptor.Replace("FRFX", "FA"), Registration.Foreign);
            copy.RegistrationInfo.Source = "other";
            Expect(copy, Descriptor, Registration.Foreign);
            copy.RegistrationInfo.Source = source;
            copy.Actions.Item(1).Arguments = "other";
            Expect(copy, Descriptor, Registration.Damaged);
            copy.Actions.Item(1).Arguments = "";
            copy.Actions.Item(1).Path = Path.Combine(directory, "Other.exe");
            Expect(copy, Descriptor, Registration.Damaged);
            copy.Actions.Item(1).Path = image;
            copy.Triggers.Create(9);
            Expect(copy, Descriptor, Registration.Damaged);
        }
    }
}
