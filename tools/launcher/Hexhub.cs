// Hexhub.exe – tiny starter: runs core\start.ps1 (backend + Edge app window + watchdog) without any console window.
// Does the same as Hexhub.vbs, which stays in the package for older shortcuts and updaters.
// Built by tools/launcher/build.js with the .NET Framework compiler that ships with Windows (C# 5).
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("Hexhub")]
[assembly: AssemblyProduct("Hexhub")]
[assembly: AssemblyDescription("Hexhub by DarkWizard")]
[assembly: AssemblyCompany("DarkWizard")]

static class Launcher
{
    [STAThread]
    static int Main()
    {
        string dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        string script = Path.Combine(dir, "core", "start.ps1");
        if (!File.Exists(script))
        {
            MessageBox.Show("core\\start.ps1 was not found next to Hexhub.exe.\r\nPlease reinstall Hexhub.", "Hexhub", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        string ps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
        if (!File.Exists(ps)) ps = "powershell.exe";
        var psi = new ProcessStartInfo(ps, "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + script + "\"");
        psi.WorkingDirectory = dir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        try { Process.Start(psi); }
        catch (Exception e)
        {
            MessageBox.Show("Hexhub could not be started:\r\n" + e.Message, "Hexhub", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        return 0;
    }
}
