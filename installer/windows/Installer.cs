using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;

namespace SprintDesk.Setup
{
    /// <summary>What Setup is asked to do: made by the window or /quiet, and carried to the elevated copy as JSON.</summary>
    internal sealed class Plan
    {
        public bool Uninstall;
        public Mode Mode = Mode.SignIn;
        public int Port = Layout.DefaultPort;
        /// <summary>The host name in its address, when it isn't IIS (always Layout.IisHost): localhost or a *.localhost name.</summary>
        public string Host = Layout.IisHost;
        public string Root;
        public string DataDir;
        /// <summary>A folder to bring settings and data from (a source checkout), when the data folder has none yet.</summary>
        public string ImportFrom;
        /// <summary>Install the Sprint Desk MCP for Claude Code, and (McpWsl) for Claude Code in WSL too.</summary>
        public bool Mcp = true;
        public bool McpWsl = true;
        /// <summary>Shortcuts: in the Start menu (always for a console window, which starts from there) and on the desktop.</summary>
        public bool StartMenu = true;
        public bool Desktop;
        public bool DeleteData;
        /// <summary>A source checkout that `npm run setup` starts at sign-in: its startup entry is turned off, as this replaces it.</summary>
        public string TakeOver;
        /// <summary>Start Sprint Desk when done (and wait until it answers).</summary>
        public bool Start = true;
        public string UserSid = WindowsIdentity.GetCurrent().User?.Value;
        public string SetupExe = Program.ExePath;
        public Installed Previous;

        public Scope Scope => Modes.ScopeOf(Mode);
        /// <summary>Its address: http://sprint.localhost under IIS, else http://Host:Port.</summary>
        public string Url => Mode == Mode.Iis ? Layout.Url(Mode, 80) : $"http://{Host}:{Port}";

        /// <summary>Installing as `mode`: where an install of that scope lives (the current one's folders when it has that scope).</summary>
        public static Plan For(Mode mode, Installed previous)
        {
            var scope = Modes.ScopeOf(mode);
            bool same = previous != null && previous.Scope == scope;
            return new Plan
            {
                Mode = mode,
                Previous = previous,
                Root = same ? previous.Root : Layout.Root(scope),
                DataDir = same && previous.DataDir != null ? previous.DataDir : Layout.Data(scope),
                Port = previous != null && previous.Mode != Mode.Iis ? previous.Port : Layout.DefaultPort,
                // An update keeps the name it was reached at (localhost before 1.1), as browsers keep a page's saved
                // choices (theme, views) per address; More options can change it.
                Host = (previous != null && previous.Mode != Mode.Iis ? Layout.HostOf(previous.Url) : null) ?? Layout.IisHost,
                Mcp = previous?.Mcp ?? true,
                McpWsl = previous?.McpWsl ?? true,
                StartMenu = previous?.StartMenu ?? true,
                Desktop = previous?.Desktop ?? false,
            };
        }

        public Dictionary<string, object> ToJson(string part) => new Dictionary<string, object>
        {
            ["part"] = part,
            ["uninstall"] = Uninstall,
            ["mode"] = Modes.Id(Mode),
            ["port"] = Port,
            ["root"] = Root,
            ["dataDir"] = DataDir,
            ["importFrom"] = ImportFrom,
            ["deleteData"] = DeleteData,
            ["start"] = Start,
            ["userSid"] = UserSid,
            ["setupExe"] = SetupExe,
            ["previous"] = Previous?.Root,
            ["host"] = Host,
            ["mcp"] = Mcp,
            ["mcpWsl"] = McpWsl,
            ["startMenu"] = StartMenu,
            ["desktop"] = Desktop,
        };

        public static Plan FromJson(Dictionary<string, object> d)
        {
            string prev = Json.Str(d, "previous");
            return new Plan
            {
                Uninstall = Json.Bool(d, "uninstall"),
                Mode = Modes.Parse(Json.Str(d, "mode")) ?? Mode.SignIn,
                Port = Json.Int(d, "port", Layout.DefaultPort),
                Host = Json.Str(d, "host") ?? Layout.IisHost,
                Root = Json.Str(d, "root"),
                DataDir = Json.Str(d, "dataDir"),
                ImportFrom = Json.Str(d, "importFrom"),
                DeleteData = Json.Bool(d, "deleteData"),
                Start = Json.Bool(d, "start"),
                UserSid = Json.Str(d, "userSid"),
                SetupExe = Json.Str(d, "setupExe"),
                Previous = prev != null ? Installed.Read(prev) : null,
                // Recorded in install.json; the elevated copy never touches Claude Code (that's this user's).
                Mcp = Json.Bool(d, "mcp"),
                McpWsl = Json.Bool(d, "mcpWsl"),
                StartMenu = Json.Bool(d, "startMenu"),
                Desktop = Json.Bool(d, "desktop"),
            };
        }
    }

    /// <summary>
    /// Installing, updating, moving between modes and uninstalling. This user's part runs in the window's process
    /// (the sign-in entry, Claude Code, a console window); the machine's part (Program Files, the service, IIS) runs
    /// in an elevated copy of Setup (Elevation), or here when Setup already runs as an administrator.
    /// </summary>
    internal static class Installer
    {
        /// <summary>What Sprint Desk keeps in its data folder (lib/config.js), brought over from a source checkout.</summary>
        private static readonly string[] DataFiles =
        {
            "config.json", ".env", "focus.json", "timesheet.json", "feed.json", "notes.json", "worklog.json", "capabilities.json", "prwatch.json",
            "sessions", "textures", "backups", ".cache",
        };

        /// <summary>Things worth saying on the last screen (an import, Claude Code left as it was).</summary>
        public static readonly List<string> Notes = new List<string>();

        public static void Install(Plan plan, Log log)
        {
            Notes.Clear();
            var prev = plan.Previous;
            // This user's servers stop first: they hold the port and the files.
            if (prev != null && prev.Scope == Scope.User) StopUserServer(prev, log);
            if (plan.TakeOver != null) StopCheckout(plan.TakeOver, log);
            if (plan.Scope == Scope.Machine)
            {
                Elevation.Run(plan, "install", log);
                if (prev != null && prev.Scope == Scope.User) RemoveUserInstall(prev, false, log);
            }
            else
            {
                if (prev != null && prev.Scope == Scope.Machine) Elevation.Run(plan, "remove", log);
                InstallFiles(plan, null, log);
                ConfigureUser(plan, log);
                if (prev != null && prev.Scope == Scope.User && !Same(prev.Root, plan.Root)) RemoveUserInstall(prev, false, log);
            }
            // Unticked on an update: what the last install added comes out.
            if (plan.Mcp) RegisterMcp(plan.Root, log);
            else if (prev?.Mcp == true) UnregisterMcp(prev.Root, log);
            if (plan.Mcp && plan.McpWsl) Wsl.Register(plan.Root, log);
            else if (prev != null && prev.Mcp && prev.McpWsl) Wsl.Unregister(prev.Root, log);
            if (plan.Start)
            {
                if (plan.Mode == Mode.Console) Process.Start(new ProcessStartInfo(Path.Combine(plan.Root, "Sprint Desk.cmd")) { UseShellExecute = true, WorkingDirectory = plan.Root })?.Dispose();
                WaitForServer(plan, log);
            }
        }

        public static void Uninstall(Plan plan, Log log)
        {
            Notes.Clear();
            var prev = plan.Previous ?? throw new SetupException("Sprint Desk isn't installed.");
            log.Step("Removing Sprint Desk");
            UnregisterMcp(prev.Root, log);
            if (prev.Mcp && prev.McpWsl) Wsl.Unregister(prev.Root, log);
            if (prev.Scope == Scope.User) RemoveUserInstall(prev, plan.DeleteData, log);
            else Elevation.Run(plan, "remove", log);
        }

        /// <summary>The machine's part, in the elevated copy: install as the plan says, or remove the previous install.</summary>
        public static void Machine(Plan plan, string part, Log log)
        {
            var prev = plan.Previous;
            if (part == "remove")
            {
                RemoveMachineInstall(prev, plan.DeleteData, log);
                return;
            }
            log.Step("Stopping Sprint Desk");
            if (prev?.Mode == Mode.Service) WinService.Stop();
            Iis.Site site = null;
            if (plan.Mode == Mode.Iis)
            {
                site = Iis.Find();
                if (site != null) Iis.StopPool();
            }
            else if (prev?.Mode == Mode.Iis)
            {
                Iis.StopPool();
            }

            InstallFiles(plan, site, log);

            string root = plan.Root;
            if (plan.Mode == Mode.Iis)
            {
                log.Step("Setting up IIS");
                string module = Iis.Module();
                if (module == null)
                {
                    Iis.InstallHandler(log);
                    module = Iis.Module();
                }
                if (prev?.Mode == Mode.Service) WinService.Remove();
                Iis.WriteWebConfig(root, module, plan.DataDir);
                Iis.Configure(root, site, log);
                Access.Grant(root, Iis.PoolAccount, "RX");
                Access.LockDataFolder(plan.DataDir, plan.UserSid, Iis.PoolAccount);
                Iis.AddHostsEntry();
                Iis.StartPool();
            }
            else
            {
                log.Step("Setting up the Windows service");
                if (prev?.Mode == Mode.Iis) Iis.Remove(prev.Root);
                TryDelete(Path.Combine(root, "web.config"));
                WinService.Install(root);
                Access.Grant(root, WinService.Account, "RX");
                Access.LockDataFolder(plan.DataDir, plan.UserSid, WinService.Account);
                WinService.Start();
            }
            Entries.AddShortcuts(Scope.Machine, root, plan.Mode, plan.Url, plan.StartMenu, plan.Desktop);
            Entries.AddUninstall(Scope.Machine, root, Payload.Version);
        }

        // --- Files

        /// <summary>The app, Node.js, SprintDesk.exe, the data folder, config.json and install.json.</summary>
        private static void InstallFiles(Plan plan, Iis.Site site, Log log)
        {
            string root = plan.Root;
            Directory.CreateDirectory(root);
            log.Step($"Installing Sprint Desk {Payload.Version}");
            foreach (var old in Directory.GetFiles(root, Layout.ExeName + ".old*")) TryDelete(old);
            string next = Path.Combine(root, "app.next");
            Payload.Extract(next);
            NodeRuntime.Ensure(root, Payload.Node, log);
            CopySetup(plan.SetupExe, Path.Combine(root, Layout.ExeName));
            SwapApp(root, log);

            string data = plan.DataDir;
            Directory.CreateDirectory(Path.Combine(data, "logs"));
            string from = null;
            if (!File.Exists(Path.Combine(data, "config.json")))
            {
                string prevData = plan.Previous?.DataDir;
                if (prevData != null && !Same(prevData, data) && File.Exists(Path.Combine(prevData, "config.json"))) from = prevData;
                else if (plan.ImportFrom != null) from = plan.ImportFrom;
                else if (site?.Path != null && !Same(site.Path, root) && File.Exists(Path.Combine(site.Path, "config.json"))) from = site.Path;
            }
            else if (plan.ImportFrom != null && !Same(plan.ImportFrom, data))
            {
                from = plan.ImportFrom;
            }
            if (from != null)
            {
                log.Step("Bringing settings over");
                int n = CopyData(from, data);
                log.Info($"{n} files from {from}");
                if (!Same(from, plan.Previous?.DataDir)) Notes.Add($"Brought settings and data over from {from}.");
            }

            var hosts = site?.Bindings.Select(Iis.HostOf).Where(h => h.Length > 0).ToList() ?? new List<string>();
            WriteConfig(data, plan.Mode, plan.Port, plan.Url, hosts);
            new Installed
            {
                Root = root,
                Mode = plan.Mode,
                Scope = plan.Scope,
                Port = plan.Port,
                Url = plan.Url,
                DataDir = data,
                Version = Payload.Version,
                Mcp = plan.Mcp,
                McpWsl = plan.McpWsl,
                StartMenu = plan.StartMenu,
                Desktop = plan.Desktop,
                InstalledAt = plan.Previous != null && Same(plan.Previous.Root, root) ? plan.Previous.InstalledAt : null,
            }.Write(Payload.Node);
        }

        /// <summary>Unpacked into app.next first; then the old app moves aside and the new one into its place.</summary>
        private static void SwapApp(string root, Log log)
        {
            string app = Path.Combine(root, "app"), next = Path.Combine(root, "app.next"), old = Path.Combine(root, "app.old");
            if (Directory.Exists(old)) TryDeleteFolder(old);
            if (Directory.Exists(app))
            {
                string target = Directory.Exists(old) ? old + "-" + DateTime.Now.Ticks : old;
                Retry(() => Directory.Move(app, target), app);
                old = target;
            }
            Retry(() => Directory.Move(next, app), next);
            if (Directory.Exists(old) && !TryDeleteFolder(old)) log.Info($"Left {old}: something still has it open");
        }

        /// <summary>SprintDesk.exe is this Setup. A running copy can't be replaced but can be renamed, so it moves aside.</summary>
        private static void CopySetup(string from, string to)
        {
            if (Same(from, to)) return;
            File.Copy(from, to + ".new", true);
            if (File.Exists(to))
            {
                try
                {
                    File.Delete(to);
                }
                catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
                {
                    File.Move(to, to + ".old-" + DateTime.Now.Ticks);
                }
            }
            File.Move(to + ".new", to);
        }

        private static int CopyData(string from, string to)
        {
            int n = 0;
            foreach (var name in DataFiles)
            {
                string src = Path.Combine(from, name), dst = Path.Combine(to, name);
                if (File.Exists(src))
                {
                    if (!File.Exists(dst)) { File.Copy(src, dst); n++; }
                }
                else if (Directory.Exists(src))
                {
                    foreach (var file in Directory.EnumerateFiles(src, "*", SearchOption.AllDirectories))
                    {
                        string target = Path.Combine(dst, file.Substring(src.Length).TrimStart('\\'));
                        if (File.Exists(target)) continue;
                        Directory.CreateDirectory(Path.GetDirectoryName(target));
                        try { File.Copy(file, target); n++; } catch (IOException) { }
                    }
                }
            }
            return n;
        }

        /// <summary>
        /// The address (dashboardUrl), the port, and host names it should still answer to: an earlier address
        /// (e.g. sprintdesk.local) and the bindings kept from an IIS site Setup took over.
        /// </summary>
        private static void WriteConfig(string data, Mode mode, int port, string url, List<string> extraHosts)
        {
            string file = Path.Combine(data, "config.json");
            var cfg = Json.Read(file) ?? new Dictionary<string, object>();
            var hosts = new List<string>();
            if (cfg.TryGetValue("allowedHosts", out var existing) && existing is IEnumerable list && !(existing is string))
                foreach (var h in list) if (h is string s && s.Trim().Length > 0) hosts.Add(s.Trim().ToLowerInvariant());
            string newHost = new Uri(url).Host.ToLowerInvariant();
            if (Uri.TryCreate(Json.Str(cfg, "dashboardUrl") ?? "", UriKind.Absolute, out var oldUrl)) extraHosts.Add(oldUrl.Host);
            foreach (var h in extraHosts.Select(h => h.ToLowerInvariant()))
            {
                bool local = h == "localhost" || h == "127.0.0.1" || h.EndsWith(".localhost") || h.StartsWith("192.168.");
                if (!local && h != newHost && !hosts.Contains(h)) hosts.Add(h);
            }
            if (mode != Mode.Iis) cfg["port"] = port;
            cfg["dashboardUrl"] = url;
            if (hosts.Count > 0) cfg["allowedHosts"] = hosts.ToArray();
            Json.Write(file, cfg);
        }

        // --- This user's part

        private static void ConfigureUser(Plan plan, Log log)
        {
            string root = plan.Root;
            if (plan.Mode == Mode.SignIn)
            {
                Entries.SetRunAtSignIn(root);
                TryDelete(Path.Combine(root, "Sprint Desk.cmd"));
            }
            else
            {
                Entries.RemoveRunAtSignIn();
            }
            Entries.AddShortcuts(Scope.User, root, plan.Mode, plan.Url, plan.StartMenu, plan.Desktop);
            Entries.AddUninstall(Scope.User, root, Payload.Version);
            if (plan.Mode == Mode.SignIn && plan.Start)
            {
                log.Step("Starting Sprint Desk");
                Runner.StartBackground(root);
            }
        }

        /// <summary>The background process started at sign-in, and a console window's server.</summary>
        private static void StopUserServer(Installed prev, Log log)
        {
            if (!Runner.StopBackground()) log.Info("The background process didn't stop in time");
            foreach (var p in ProcessesUnder(prev.Root))
            {
                log.Info($"Stopping {p.Name} ({p.Id})");
                try { using (var proc = Process.GetProcessById(p.Id)) { proc.Kill(); proc.WaitForExit(5000); } } catch { }
            }
        }

        /// <summary>Turns off a source checkout's start at sign-in ("Sprint Desk.vbs", from `npm run setup`) and stops its server.</summary>
        private static void StopCheckout(string dir, Log log)
        {
            string vbs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Sprint Desk.vbs");
            if (File.Exists(vbs) && File.ReadAllText(vbs).IndexOf(dir, StringComparison.OrdinalIgnoreCase) >= 0)
            {
                TryDelete(vbs);
                Notes.Add($"Turned off the start at sign-in for {dir}.");
            }
            string script = Path.Combine(dir, "server.js");
            try
            {
                using (var search = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'node.exe'"))
                {
                    foreach (ManagementObject o in search.Get())
                    {
                        if ((o["CommandLine"] as string ?? "").IndexOf(script, StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            log.Info($"Stopping the server from {dir}");
                            try { using (var p = Process.GetProcessById(Convert.ToInt32(o["ProcessId"]))) { p.Kill(); p.WaitForExit(5000); } } catch { }
                        }
                        o.Dispose();
                    }
                }
            }
            catch (ManagementException) { }
        }

        private sealed class Proc
        {
            public int Id;
            public string Name;
        }

        /// <summary>Node running app\server.js from this install, and the console window running it (not Claude Code's tools).</summary>
        private static List<Proc> ProcessesUnder(string root)
        {
            var found = new List<Proc>();
            try
            {
                using (var search = new ManagementObjectSearcher("SELECT ProcessId, Name, ExecutablePath, CommandLine FROM Win32_Process WHERE Name = 'node.exe' OR Name = 'cmd.exe'"))
                {
                    foreach (ManagementObject o in search.Get())
                    {
                        string name = o["Name"] as string, exe = o["ExecutablePath"] as string ?? "", cmd = o["CommandLine"] as string ?? "";
                        bool node = name == "node.exe" && exe.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase) && cmd.IndexOf("server.js", StringComparison.OrdinalIgnoreCase) >= 0;
                        bool console = name == "cmd.exe" && cmd.IndexOf(Path.Combine(root, "Sprint Desk.cmd"), StringComparison.OrdinalIgnoreCase) >= 0;
                        if (node || console) found.Add(new Proc { Id = Convert.ToInt32(o["ProcessId"]), Name = name });
                        o.Dispose();
                    }
                }
            }
            catch (ManagementException) { }
            // The console window first, so it doesn't stop to say its server ended.
            return found.OrderBy(p => p.Name == "cmd.exe" ? 0 : 1).ToList();
        }

        private static void RemoveUserInstall(Installed prev, bool deleteData, Log log)
        {
            StopUserServer(prev, log);
            Entries.RemoveRunAtSignIn();
            Entries.RemoveShortcuts(Scope.User);
            Entries.RemoveUninstall(Scope.User);
            RemoveFolder(prev.Root, log);
            if (deleteData) RemoveFolder(prev.DataDir, log);
        }

        private static void RemoveMachineInstall(Installed prev, bool deleteData, Log log)
        {
            if (prev == null) return;
            log.Step("Removing the old install");
            if (prev.Mode == Mode.Service) WinService.Remove();
            if (prev.Mode == Mode.Iis) Iis.Remove(prev.Root);
            Entries.RemoveShortcuts(Scope.Machine);
            Entries.RemoveUninstall(Scope.Machine);
            RemoveFolder(prev.Root, log);
            if (deleteData) RemoveFolder(prev.DataDir, log);
        }

        private static void RemoveFolder(string dir, Log log)
        {
            if (dir == null || !Directory.Exists(dir)) return;
            if (TryDeleteFolder(dir)) return;
            string who = Locks.Holders(SafeFiles(dir));
            log.Info($"Left {dir}{(who != null ? ": " + who + " has files in it open" : "")}. Delete it later.");
            Notes.Add($"{dir} is still there ({who ?? "files in use"}). Delete it later.");
        }

        // --- Claude Code

        private static Tool.Result Claude(string args) => Tool.Sys("cmd.exe", "/d /s /c \"claude " + args + "\"", 60000);

        // Claude Code's name for Sprint Desk's tools. Before 1.1 they were "ado", a name other Azure DevOps servers use too.
        private const string McpName = "sprint-desk", OldMcpName = "ado";

        /// <summary>
        /// Adds Sprint Desk's tools (the "sprint-desk" MCP server) to this user's Claude Code, run by this install's
        /// Node.js. One that points at another copy is left as it is, unless that copy is gone. An "ado" server is
        /// Sprint Desk's from before the rename only when it runs a Sprint Desk; anyone else's is never touched.
        /// </summary>
        private static void RegisterMcp(string root, Log log)
        {
            string node = Path.Combine(root, "node", "node.exe"), mcp = Path.Combine(root, "app", "mcp.js");
            var get = Claude($"mcp get {McpName}");
            if (get.Code == 9009 || get.Output.Contains("is not recognized"))
            {
                log.Info("Claude Code isn't installed for Windows: skipped the Sprint Desk MCP");
                return;
            }
            log.Step("Installing the Sprint Desk MCP");
            var old = Claude($"mcp get {OldMcpName}");
            if (old.Ok)
            {
                string was = old.Output.IndexOf(mcp, StringComparison.OrdinalIgnoreCase) >= 0 ? mcp : SprintDeskMcp(old.Output);
                if (was != null && (was == mcp || !File.Exists(was))) Claude($"mcp remove {OldMcpName} -s user");
                else if (was != null)
                {
                    Notes.Add($"Claude Code's \"{OldMcpName}\" MCP still runs {was}.");
                    return;
                }
            }
            if (get.Ok)
            {
                if (get.Output.IndexOf(mcp, StringComparison.OrdinalIgnoreCase) >= 0) return;
                string other = OtherMcp(get.Output);
                if (other != null && File.Exists(other))
                {
                    Notes.Add($"Claude Code's Sprint Desk MCP still runs {other}.");
                    return;
                }
                Claude($"mcp remove {McpName} -s user");
            }
            var add = Claude($"mcp add {McpName} -s user -- {Tool.Quote(node)} {Tool.Quote(mcp)}");
            if (!add.Ok) Notes.Add("Couldn't install the Sprint Desk MCP: " + add.Output);
        }

        private static string OtherMcp(string output)
        {
            var m = System.Text.RegularExpressions.Regex.Match(output, @"([A-Za-z]:\\[^""\r\n]*?mcp(?:-server)?\.(?:m?js))", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            return m.Success ? m.Groups[1].Value : null;
        }

        /// <summary>The mcp.js a Claude Code server runs when it's a Sprint Desk's (an install or a source copy), else null.</summary>
        private static string SprintDeskMcp(string output)
        {
            string path = OtherMcp(output);
            if (path == null) return null;
            string dir = Path.GetDirectoryName(path);
            bool install = File.Exists(Path.Combine(dir, "..", "install.json")) && File.Exists(Path.Combine(dir, "server.js"));
            bool source = File.Exists(Path.Combine(dir, "lib", "ado.js")) && File.Exists(Path.Combine(dir, "server.js"));
            bool gone = !File.Exists(path) && path.IndexOf("sprint", StringComparison.OrdinalIgnoreCase) >= 0;
            return install || source || gone ? path : null;
        }

        private static void UnregisterMcp(string root, Log log)
        {
            string mcp = Path.Combine(root, "app", "mcp.js");
            foreach (var name in new[] { McpName, OldMcpName })
            {
                var get = Claude($"mcp get {name}");
                if (get.Ok && get.Output.IndexOf(mcp, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    log.Info("Removing the Sprint Desk MCP from Claude Code");
                    Claude($"mcp remove {name} -s user");
                }
            }
        }

        // --- Checks

        /// <summary>Asks the new server its version until it answers with this one.</summary>
        private static void WaitForServer(Plan plan, Log log)
        {
            log.Step("Waiting for Sprint Desk to start");
            int port = plan.Mode == Mode.Iis ? 80 : plan.Port;
            string host = plan.Mode == Mode.Iis ? Layout.IisHost : "localhost:" + plan.Port;
            var until = DateTime.UtcNow.AddSeconds(plan.Mode == Mode.Iis ? 90 : 45);
            string last = null;
            while (DateTime.UtcNow < until)
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create($"http://127.0.0.1:{port}/api/updates");
                    req.Host = host;
                    req.Timeout = 10000;
                    using (var res = req.GetResponse())
                    using (var reader = new StreamReader(res.GetResponseStream()))
                    {
                        string version = Json.Str(Json.Parse(reader.ReadToEnd()), "current");
                        if (version == Payload.Version) return;
                        last = $"version {version} answered";
                    }
                }
                catch (WebException e)
                {
                    last = e.Message;
                }
                catch (Exception e)
                {
                    last = e.Message;
                }
                Thread.Sleep(1000);
            }
            string logs = Path.Combine(plan.DataDir, "logs");
            throw new SetupException($"Sprint Desk didn't start at {plan.Url} ({last}). Its logs are in {logs}.");
        }

        public static bool PortFree(int port)
        {
            try
            {
                var l = new TcpListener(IPAddress.Loopback, port);
                l.Start();
                l.Stop();
                return true;
            }
            catch (SocketException)
            {
                return false;
            }
        }

        // --- Helpers

        public static bool Same(string a, string b) =>
            a != null && b != null && string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);

        /// <summary>Tries for a few seconds (Defender often holds new files briefly), then names what holds them.</summary>
        private static void Retry(Action action, string dir)
        {
            for (int i = 0; ; i++)
            {
                try
                {
                    action();
                    return;
                }
                catch (Exception e) when ((e is IOException || e is UnauthorizedAccessException) && i < 20)
                {
                    Thread.Sleep(300);
                }
                catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
                {
                    string who = Locks.Holders(SafeFiles(dir));
                    throw new SetupException(who != null ? $"{who} has Sprint Desk's files open. Close it and try again." : $"Couldn't replace {dir}: {e.Message}");
                }
            }
        }

        private static IEnumerable<string> SafeFiles(string dir)
        {
            try
            {
                return Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories).Take(2000).ToList();
            }
            catch
            {
                return new string[0];
            }
        }

        private static void TryDelete(string file)
        {
            try { if (File.Exists(file)) File.Delete(file); } catch { }
        }

        private static bool TryDeleteFolder(string dir)
        {
            for (int i = 0; i < 10; i++)
            {
                try
                {
                    if (!Directory.Exists(dir)) return true;
                    // A junction (node) is removed as a link, not followed.
                    foreach (var sub in Directory.GetDirectories(dir, "*", SearchOption.TopDirectoryOnly))
                        if ((File.GetAttributes(sub) & FileAttributes.ReparsePoint) != 0) Directory.Delete(sub);
                    Directory.Delete(dir, true);
                    return true;
                }
                catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
                {
                    Thread.Sleep(300);
                }
            }
            return false;
        }
    }

    /// <summary>The machine's part runs in a copy of Setup started with admin rights (one UAC prompt).</summary>
    internal static class Elevation
    {
        public static bool IsAdmin => new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);

        public static void Run(Plan plan, string part, Log log)
        {
            if (IsAdmin)
            {
                Installer.Machine(plan, part, log);
                return;
            }
            Directory.CreateDirectory(Layout.SetupLogs);
            string file = Path.Combine(Layout.SetupLogs, "plan-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".json");
            Json.Write(file, plan.ToJson(part));
            Process p;
            try
            {
                p = Process.Start(new ProcessStartInfo(Program.ExePath, "/elevated " + Tool.Quote(file)) { Verb = "runas", UseShellExecute = true });
            }
            catch (Win32Exception e) when (e.NativeErrorCode == 1223)
            {
                throw new SetupException("This needs an administrator's approval, and it was declined. Nothing changed.");
            }
            long pos = 0;
            using (p)
            {
                while (!p.WaitForExit(150)) pos = Follow(file + ".log", pos, log);
            }
            Follow(file + ".log", pos, log);
            var result = Json.Read(file + ".result");
            foreach (var n in (Json.Str(result, "notes") ?? "").Split('\n').Where(n => n.Length > 0)) Installer.Notes.Add(n);
            foreach (var f in new[] { file, file + ".log", file + ".result" }) try { File.Delete(f); } catch { }
            if (result == null) throw new SetupException("The part of Setup that runs as an administrator stopped without saying why.");
            if (!Json.Bool(result, "ok")) throw new SetupException(Json.Str(result, "error") ?? "Setup couldn't finish.");
        }

        /// <summary>Passes on the elevated copy's log lines ("HH:mm:ss # step" or "HH:mm:ss detail").</summary>
        private static long Follow(string file, long pos, Log log)
        {
            try
            {
                using (var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    if (fs.Length <= pos) return pos;
                    fs.Position = pos;
                    var bytes = new byte[fs.Length - pos];
                    int read = fs.Read(bytes, 0, bytes.Length);
                    string text = Encoding.UTF8.GetString(bytes, 0, read);
                    int end = text.LastIndexOf('\n');
                    if (end < 0) return pos;
                    foreach (var raw in text.Substring(0, end).Split('\n'))
                    {
                        string line = raw.TrimEnd('\r');
                        if (line.Length > 9) line = line.Substring(9);
                        if (line.StartsWith("# ")) log.Step(line.Substring(2));
                        else log.Info(line);
                    }
                    return pos + Encoding.UTF8.GetByteCount(text.Substring(0, end + 1));
                }
            }
            catch (IOException)
            {
                return pos;
            }
        }

        /// <summary>SprintDesk.exe /elevated plan.json: the elevated copy.</summary>
        public static int Child(string file)
        {
            var log = new Log(file + ".log");
            var result = new Dictionary<string, object>();
            try
            {
                var d = Json.Read(file) ?? throw new SetupException("Setup's plan is missing.");
                Installer.Notes.Clear();
                Installer.Machine(Plan.FromJson(d), Json.Str(d, "part"), log);
                result["ok"] = true;
            }
            catch (SetupException e)
            {
                result["ok"] = false;
                result["error"] = e.Message;
            }
            catch (Exception e)
            {
                log.Info(e.ToString());
                result["ok"] = false;
                result["error"] = e.Message;
            }
            result["notes"] = string.Join("\n", Installer.Notes);
            Json.Write(file + ".result", result);
            return Json.Bool(result, "ok") ? 0 : 1;
        }
    }

    /// <summary>Which programs have files open (Restart Manager), to name them when a file can't be replaced.</summary>
    internal static class Locks
    {
        public static string Holders(IEnumerable<string> files)
        {
            var list = files.ToArray();
            if (list.Length == 0) return null;
            var key = new StringBuilder(64);
            if (RmStartSession(out uint session, 0, key) != 0) return null;
            try
            {
                if (RmRegisterResources(session, (uint)list.Length, list, 0, null, 0, null) != 0) return null;
                uint count = 0, reasons = 0;
                int r = RmGetList(session, out uint needed, ref count, null, ref reasons);
                if (r != 234 /* ERROR_MORE_DATA */ || needed == 0) return null;
                var infos = new RM_PROCESS_INFO[needed];
                count = needed;
                if (RmGetList(session, out needed, ref count, infos, ref reasons) != 0) return null;
                var names = infos.Take((int)count).Select(i => i.strAppName).Where(n => !string.IsNullOrEmpty(n)).Distinct().ToList();
                return names.Count > 0 ? string.Join(", ", names) : null;
            }
            finally
            {
                RmEndSession(session);
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RM_UNIQUE_PROCESS
        {
            public int dwProcessId;
            public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct RM_PROCESS_INFO
        {
            public RM_UNIQUE_PROCESS Process;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
            public int ApplicationType;
            public uint AppStatus;
            public uint TSSessionId;
            [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
        }

        [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
        private static extern int RmStartSession(out uint session, int flags, StringBuilder key);

        [DllImport("rstrtmgr.dll")]
        private static extern int RmEndSession(uint session);

        [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
        private static extern int RmRegisterResources(uint session, uint nFiles, string[] files, uint nApps, RM_UNIQUE_PROCESS[] apps, uint nServices, string[] services);

        [DllImport("rstrtmgr.dll")]
        private static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] infos, ref uint reasons);
    }
}
