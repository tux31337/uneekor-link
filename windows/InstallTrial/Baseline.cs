using Microsoft.Win32;
using System;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Text;

namespace Link025
{
    // Compare persistent settings without exporting account names, paths or firewall rules.
    internal sealed class Baseline
    {
        private readonly string digest;
        private readonly int services;
        private readonly int rules;

        internal Baseline(string userA, string userB)
        {
            using var buffer = new MemoryStream();
            using var writer = new BinaryWriter(buffer);
            writer.Write(Package.Hash(File.ReadAllBytes(Program.Self)));
            writer.Write(userA);
            writer.Write(userB);
            writer.Write(Directory.GetAccessControl(Path.GetDirectoryName(Guest.Root))
                .GetSecurityDescriptorSddlForm(AccessControlSections.Access | AccessControlSections.Owner));
            using var entries = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services");
            writer.Write(entries.GetAccessControl().GetSecurityDescriptorSddlForm(AccessControlSections.Access));
            foreach (string name in entries.GetSubKeyNames().OrderBy(s => s, StringComparer.Ordinal))
            {
                using var entry = entries.OpenSubKey(name);
                int type = (int)entry.GetValue("Type", 0);
                // SERVICE_USERSERVICE_INSTANCE changes on logon. Keep the persistent templates.
                if ((type & 0x80) != 0) continue;
                writer.Write(name);
                writer.Write(type);
                foreach (string field in new[] { "Start", "ImagePath", "ObjectName" })
                    writer.Write(entry.GetValue(field, "", RegistryValueOptions.DoNotExpandEnvironmentNames).ToString());
                services++;
            }
            writer.Write(services);
            rules = WriteRules(writer, @"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules", true)
                + WriteRules(writer, @"SOFTWARE\Policies\Microsoft\WindowsFirewall\FirewallRules", false);
            digest = Package.Hash(buffer.ToArray());
        }

        private static int WriteRules(BinaryWriter writer, string path, bool required)
        {
            using var key = Registry.LocalMachine.OpenSubKey(path);
            if (key == null && required) throw new InvalidDataException("Cannot inspect firewall rules");
            writer.Write(key != null);
            if (key == null) return 0;
            writer.Write(key.GetAccessControl().GetSecurityDescriptorSddlForm(AccessControlSections.Access));
            var names = key.GetValueNames();
            writer.Write(names.Length);
            foreach (string name in names.OrderBy(s => s, StringComparer.Ordinal))
            {
                writer.Write(name);
                writer.Write((string)key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames));
            }
            return names.Length;
        }

        internal void Describe() =>
            Console.WriteLine($"{DateTime.UtcNow:O} service keys {services}, firewall rules {rules}, SHA256 {digest}");

        // A short comparison code is transcribed outside the VM. Only the hypervisor
        // operator can attest which snapshot was actually restored.
        private string Code(string nonce) =>
            nonce + "-" + Package.Hash(Encoding.ASCII.GetBytes(nonce + digest)).Substring(0, 16);

        internal string Mark(string marker)
        {
            string code = Code(Guid.NewGuid().ToString("N").Substring(0, 8).ToUpperInvariant());
            Engine.Create(marker, Encoding.ASCII.GetBytes(code));
            if (File.ReadAllText(marker) != code) throw new IOException("Marker readback failed");
            return code;
        }

        private void CheckCode(string code)
        {
            if (code.Length != 25 || !uint.TryParse(code.Substring(0, 8),
                System.Globalization.NumberStyles.AllowHexSpecifier, null, out _) ||
                Code(code.Substring(0, 8)) != code)
                throw new InvalidOperationException("Baseline mismatch");
        }

        internal void Compare(string code, string marker)
        {
            CheckCode(code);
            // File.Exists also returns false on access errors. Only accept actual absence.
            try { File.GetAttributes(marker); }
            catch (FileNotFoundException) { return; }
            throw new InvalidOperationException("Restore marker still present");
        }

        // Transcription check for the operator, not authentication or proof of a VM restore.
        // Include the original nonce so an earlier B check cannot be mixed into a new run.
        private string Confirmation(string code) =>
            Package.Hash(Encoding.ASCII.GetBytes($"LinkLabB|{code}|{digest}")).Substring(0, 12);

        internal string CheckUserB(string code, string marker)
        {
            Compare(code, marker);
            return Confirmation(code);
        }

        internal void RequirePair(string code, string confirmation)
        {
            CheckCode(code);
            if (Confirmation(code) != confirmation)
                throw new InvalidOperationException("Expected LinkLabB guest-check confirmation for this restore");
        }
    }
}
