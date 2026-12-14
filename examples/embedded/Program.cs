using System;
using System.Runtime.InteropServices;

internal static class Program
{
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int ShowWindow();

    [DllImport("link_embedded_sim", CallingConvention = CallingConvention.Cdecl)]
    private static extern int link_run_simulator(ShowWindow show);

    private static int ShowSimulatedWindow()
    {
        try
        {
            Console.WriteLine("Simulated window shown inside .NET host");
            return 1;
        }
        catch (Exception)
        {
            // Exceptions must stay on the managed side of the callback.
            return 0;
        }
    }

    private static int Main() => link_run_simulator(ShowSimulatedWindow);
}
