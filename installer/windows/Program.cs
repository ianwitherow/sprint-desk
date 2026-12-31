using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Threading;
using System.Windows.Forms;

namespace SprintDesk.Setup
{
    /// <summary>
    /// One exe, several jobs:
    ///   (none)            the Setup window: install, update (/update starts at once), /modify, /uninstall;
    ///                     /root=dir for an install somewhere other than its usual folder
    ///   /quiet            no window: /mode=signin|service|iis|console /port=N /host=name /root=dir /data=dir /import=dir
    ///                     /no-mcp /no-wsl-mcp /no-start /shortcuts=start,desktop|none (default: as before, or
    ///                     the Start menu only), or /uninstall [/delete-data]. Exit code 0 when it worked.
    ///   /run              the background process started at sign-in (keeps the server running)
    ///   /stop             asks that background process to stop
    ///   /service          the Windows service
    ///   /elevated plan    the part of Setup that needs admin rights (Elevation)
    ///   /render dir       every screen as a PNG, for checking the layout
    /// An install keeps a copy as SprintDesk.exe. Run from there (Installed apps: Modify, Uninstall), it first
    /// copies itself to the temp folder and runs that copy, so it can replace or remove the install's files.
    /// </summary>
    internal static class Program
    {
        public static string ExePath => System.Reflection.Assembly.GetExecutingAssembly().Location;
        public static string Version => Payload.Version;
        public static string Repo => Payload.Repo ?? "ianwitherow/sprint-desk";
        private static string Here => Path.GetDirectoryName(ExePath);

        [STAThread]
        private static int Main(string[] argv)
        {
            var args = new Args(argv);
            if (args.Has("service"))
            {
                ServiceBase.Run(new Service());
                return 0;
            }
            if (args.Has("run")) return Runner.RunInBackground(Here);
            if (args.Has("stop")) return Runner.StopBackground() ? 0 : 1;
            if (args.Has("elevated")) return Elevation.Child(args["elevated"]);
            if (args.Has("render")) return SetupForm.Render(args["render"]);
            if (RunFromTemp(argv)) return 0;
            if (args.Has("quiet")) return Quiet(args);
            return Window(args);
        }

        private static int Window(Args args)
        {
            using (new Mutex(true, @"Local\SprintDeskSetup", out bool first))
            {
                if (!first)
                {
                    BringToFront();
                    return 0;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new SetupForm(args));
            }
            return 0;
        }

        /// <summary>A second Setup brings the open one forward rather than starting again.</summary>
        private static void BringToFront()
        {
            int self = Process.GetCurrentProcess().Id;
            foreach (var p in Process.GetProcesses())
            {
                using (p)
                {
                    try
                    {
                        if (p.Id == self || p.MainWindowHandle == IntPtr.Zero || p.MainWindowTitle != SetupForm.Title) continue;
                        ShowWindow(p.MainWindowHandle, 9 /* SW_RESTORE */);
                        SetForegroundWindow(p.MainWindowHandle);
                        return;
                    }
                    catch { }
                }
            }
        }

        private static bool RunFromTemp(string[] argv)
        {
            if (Installed.Read(Here) == null) return false;
            string dir = Layout.SetupLogs;
            Directory.CreateDirectory(dir);
            foreach (var old in Directory.GetFiles(dir, "SprintDeskSetup-*.exe")) try { File.Delete(old); } catch { }
            string copy = Path.Combine(dir, $"SprintDeskSetup-{Process.GetCurrentProcess().Id}.exe");
            File.Copy(ExePath, copy, true);
            Process.Start(new ProcessStartInfo(copy, string.Join(" ", argv.Select(Tool.Quote))) { UseShellExecute = false, WorkingDirectory = dir })?.Dispose();
            return true;
        }

        private static int Quiet(Args args)
        {
            AttachConsole(-1);
            Directory.CreateDirectory(Layout.SetupLogs);
            var log = new Log(Path.Combine(Layout.SetupLogs, "setup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".log"), s => Console.WriteLine("> " + s), null);
            try
            {
                string root = args["root"];
                var prev = root != null ? Installed.Read(root) : Installed.Find();
                if (args.Has("uninstall"))
                {
                    if (prev == null)
                    {
                        Console.WriteLine("Sprint Desk isn't installed.");
                        return 0;
                    }
                    var p = Plan.For(prev.Mode, prev);
                    p.Uninstall = true;
                    p.DeleteData = args.Has("delete-data");
                    Installer.Uninstall(p, log);
                    foreach (var n in Installer.Notes) Console.WriteLine(n);
                    Console.WriteLine("Sprint Desk was uninstalled.");
                    return 0;
                }
                var mode = args["mode"] != null ? Modes.Parse(args["mode"]) ?? throw new SetupException("Modes: signin, service, iis, console.") : prev?.Mode ?? Mode.SignIn;
                var plan = Plan.For(mode, prev);
                if (root != null) plan.Root = Path.GetFullPath(root);
                if (args["data"] != null) plan.DataDir = Path.GetFullPath(args["data"]);
                if (args["port"] != null) plan.Port = int.Parse(args["port"]);
                if (args["host"] != null)
                {
                    if (!Layout.LocalName(args["host"])) throw new SetupException("The host must be localhost or a name ending in .localhost.");
                    plan.Host = args["host"].ToLowerInvariant();
                }
                plan.ImportFrom = args["import"];
                if (args.Has("no-mcp")) plan.Mcp = false;
                if (args.Has("no-wsl-mcp")) plan.McpWsl = false;
                if (args.Has("shortcuts"))
                {
                    string where = (args["shortcuts"] ?? "").ToLowerInvariant();
                    plan.StartMenu = where.Contains("start");
                    plan.Desktop = where.Contains("desktop");
                }
                plan.Start = !args.Has("no-start");
                if (mode != Mode.Iis && plan.Start && (prev == null || prev.Port != plan.Port) && !Installer.PortFree(plan.Port))
                    throw new SetupException($"Port {plan.Port} is in use: choose another with /port=N.");
                Installer.Install(plan, log);
                foreach (var n in Installer.Notes) Console.WriteLine(n);
                Console.WriteLine($"Sprint Desk {Payload.Version} is ready at {plan.Url}");
                return 0;
            }
            catch (SetupException e)
            {
                log.Info("Failed: " + e.Message);
                Console.Error.WriteLine(e.Message);
                return 1;
            }
            catch (Exception e)
            {
                log.Info(e.ToString());
                Console.Error.WriteLine(e.Message);
                return 1;
            }
        }

        [DllImport("kernel32.dll")]
        private static extern bool AttachConsole(int processId);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int cmd);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);
    }

    /// <summary>/name, /name=value, /name value (also -- in place of /).</summary>
    internal sealed class Args
    {
        private readonly Dictionary<string, string> _values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        public Args(string[] argv)
        {
            for (int i = 0; i < argv.Length; i++)
            {
                string a = argv[i];
                if (!a.StartsWith("/") && !a.StartsWith("-")) continue;
                string name = a.TrimStart('/', '-'), value = null;
                int eq = name.IndexOf('=');
                if (eq > 0)
                {
                    value = name.Substring(eq + 1);
                    name = name.Substring(0, eq);
                }
                else if (i + 1 < argv.Length && !argv[i + 1].StartsWith("/") && !argv[i + 1].StartsWith("-"))
                {
                    value = argv[++i];
                }
                _values[name] = value;
            }
        }

        public bool Has(string name) => _values.ContainsKey(name);

        public string this[string name] => _values.TryGetValue(name, out var v) ? v : null;
    }
}
