using System.ServiceProcess;

// Deliberately inert. The registration test has no game installer, IPC, or background work.
internal sealed class RegistrationTest : ServiceBase
{
    private RegistrationTest()
    {
        ServiceName = "UneekorLauncherRegistrationTest";
        AutoLog = false;
    }

    private static void Main() => Run(new RegistrationTest());
}
