using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.ServiceProcess;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace SprintDesk.Setup
{
    /// <summary>Node.js for the install: the official Windows build, checked against nodejs.org's SHA-256 list.</summary>
    internal static class NodeRuntime
    {
        public static string Arch => RuntimeInformation.OSArchitecture == Architecture.Arm64 ? "arm64" : "x64";

        /// <summary>
        /// Points root\node (a junction) at Node.js `version` under root\runtime, downloading it first when it isn't
        /// there. Old versions are removed when nothing holds them (a Claude Code MCP may still run on one).
        /// </summary>
        public static void Ensure(string root, string version, Log log)
        {
            string name = $"node-v{version}-win-{Arch}";
            string runtime = Path.Combine(root, "runtime");
            string dir = Path.Combine(runtime, name);
            if (!File.Exists(Path.Combine(dir, "node.exe")))
            {
                log.Step($"Getting Node.js {version}");
                string baseUrl = $"https://nodejs.org/dist/v{version}/";
                string sums = Download.Text(baseUrl + "SHASUMS256.txt");
                string sha = Regex.Match(sums, @"^([0-9a-f]{64})\s+" + Regex.Escape(name) + @"\.zip$", RegexOptions.Multiline).Groups[1].Value;
                if (sha.Length == 0) throw new SetupException($"nodejs.org has no {name}.zip.");
                string zip = Path.Combine(runtime, name + ".zip");
                Download.File(baseUrl + name + ".zip", zip, sha, log);
                string tmp = Path.Combine(runtime, ".unpack");
                if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
                ZipFile.ExtractToDirectory(zip, tmp);
                if (Directory.Exists(dir)) Directory.Delete(dir, true);
                Directory.Move(Path.Combine(tmp, name), dir);
                Directory.Delete(tmp, true);
                File.Delete(zip);
                log.Info($"Node.js {version} in {dir}");
            }
            Junction(Path.Combine(root, "node"), dir);
            foreach (var old in Directory.GetDirectories(runtime, "node-v*").Where(d => !string.Equals(d, dir, StringComparison.OrdinalIgnoreCase)))
            {
                try { Directory.Delete(old, true); } catch { log.Info($"Left {old} for now: something still uses it"); }
            }
        }

        private static void Junction(string link, string target)
        {
            if (Directory.Exists(link)) Tool.Sys("cmd.exe", "/c rmdir " + Tool.Quote(link));
            var r = Tool.Sys("cmd.exe", "/c mklink /J " + Tool.Quote(link) + " " + Tool.Quote(target));
            if (!r.Ok) throw new SetupException("Couldn't link the Node.js folder: " + r.Output);
        }
    }

    internal static class Download
    {
        static Download()
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        }

        private static HttpWebRequest Request(string url)
        {
            var r = (HttpWebRequest)WebRequest.Create(url);
            r.UserAgent = "SprintDeskSetup/" + Program.Version;
            r.Timeout = 30000;
            r.ReadWriteTimeout = 60000;
            return r;
        }

        public static string Text(string url)
        {
            try
            {
                using (var res = Request(url).GetResponse())
                using (var reader = new StreamReader(res.GetResponseStream())) return reader.ReadToEnd();
            }
            catch (WebException e)
            {
                throw new SetupException($"Couldn't reach {new Uri(url).Host} ({e.Message}).");
            }
        }

        /// <summary>Downloads through file.part, checked against the SHA-256 when given.</summary>
        public static void File(string url, string file, string sha256, Log log)
        {
            string part = file + ".part";
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            try
            {
                using (var res = Request(url).GetResponse())
                using (var input = res.GetResponseStream())
                using (var output = System.IO.File.Create(part))
                using (var hash = SHA256.Create())
                {
                    var buffer = new byte[81920];
                    long got = 0, total = res.ContentLength, shown = 0;
                    int n;
                    while ((n = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        output.Write(buffer, 0, n);
                        hash.TransformBlock(buffer, 0, n, null, 0);
                        got += n;
                        if (total > 0 && got - shown > total / 10) { shown = got; log.Info($"  {100 * got / total}%"); }
                    }
                    hash.TransformFinalBlock(new byte[0], 0, 0);
                    string digest = string.Concat(hash.Hash.Select(b => b.ToString("x2")));
                    if (sha256 != null && !string.Equals(digest, sha256, StringComparison.OrdinalIgnoreCase))
                        throw new SetupException($"The download of {Path.GetFileName(file)} doesn't match its SHA-256, so it wasn't used. Try again.");
                }
            }
            catch (WebException e)
            {
                try { System.IO.File.Delete(part); } catch { }
                throw new SetupException($"Couldn't download {Path.GetFileName(file)} ({e.Message}).");
            }
            catch
            {
                try { System.IO.File.Delete(part); } catch { }
                throw;
            }
            if (System.IO.File.Exists(file)) System.IO.File.Delete(file);
            System.IO.File.Move(part, file);
        }
    }

    /// <summary>IIS, through appcmd (always there with IIS; it needs admin rights to read IIS's settings).</summary>
    internal static class Iis
    {
        private static string InetSrv => Path.Combine(Tool.System32, "inetsrv");
        private static string AppCmd => Path.Combine(InetSrv, "appcmd.exe");
        public static string PoolAccount => @"IIS AppPool\" + Layout.PoolName;

        /// <summary>IIS with its management tools; readable without admin rights.</summary>
        public static bool Installed
        {
            get
            {
                using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\InetStp")) return key != null && File.Exists(AppCmd);
            }
        }

        // IIS needs a module to run Node.js: ASP.NET Core's (from the .NET Hosting Bundle), or HttpPlatformHandler,
        // which is small and which Setup installs when neither is there.
        public const string HandlerUrl = "https://go.microsoft.com/fwlink/?LinkId=690721";

        private static bool Extension(string name)
        {
            using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\IIS Extensions\" + name)) return key != null;
        }

        /// <summary>The module to use, from the registry (no admin rights needed); null when IIS has neither.</summary>
        public static string Module() =>
            Extension("IIS AspNetCore Module V2") ? "AspNetCoreModuleV2" : Extension("HttpPlatformHandler") || File.Exists(Path.Combine(InetSrv, "httpPlatformHandler.dll")) ? "httpPlatformHandler" : null;

        public static Tool.Result Run(string args) => Tool.Run(AppCmd, args);

        /// <summary>HttpPlatformHandler from Microsoft (checked: signed by Microsoft), installed quietly.</summary>
        public static void InstallHandler(Log log)
        {
            if (NodeRuntime.Arch != "x64") throw new SetupException("IIS needs ASP.NET Core's module on this PC: install the .NET Hosting Bundle, then run Setup again.");
            log.Step("Adding IIS's handler for Node.js (HttpPlatformHandler)");
            string msi = Path.Combine(Path.GetTempPath(), "httpPlatformHandler_amd64.msi");
            Download.File(HandlerUrl, msi, null, log);
            var sig = Tool.Sys(@"WindowsPowerShell\v1.0\powershell.exe",
                "-NoProfile -NonInteractive -Command \"$s = Get-AuthenticodeSignature -LiteralPath '" + msi.Replace("'", "''") + "'; if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match 'O=Microsoft Corporation') { 'ok' } else { [string]$s.Status }\"");
            if (sig.Output.Trim() != "ok")
            {
                File.Delete(msi);
                throw new SetupException("The HttpPlatformHandler download isn't signed by Microsoft, so it wasn't installed.");
            }
            var r = Tool.Sys("msiexec.exe", "/i " + Tool.Quote(msi) + " /quiet /norestart", 300000);
            try { File.Delete(msi); } catch { }
            if (r.Code != 0 && r.Code != 3010) throw new SetupException($"Installing HttpPlatformHandler failed (msiexec {r.Code}).");
            if (Module() == null) throw new SetupException("HttpPlatformHandler installed, but IIS doesn't list it yet. Restart IIS (iisreset), then run Setup again.");
        }

        /// <summary>The site Setup manages ("Sprint Desk"; scripts/setup-iis.ps1 makes one by the same name).</summary>
        public sealed class Site
        {
            public string Path;
            public List<string> Bindings = new List<string>();
        }

        public static Site Find()
        {
            var r = Run($"list site {Tool.Quote(Layout.SiteName)} /text:bindings");
            if (!r.Ok) return null;
            var site = new Site { Bindings = r.Output.Split(',').Select(b => b.Trim()).Where(b => b.Length > 0).ToList() };
            var path = Run($"list vdir {Tool.Quote(Layout.SiteName + "/")} /text:physicalPath");
            if (path.Ok && path.Output.Length > 0) site.Path = Environment.ExpandEnvironmentVariables(path.Output.Trim());
            return site;
        }

        /// <summary>"http/*:80:sprintdesk.local" to "sprintdesk.local" ("" for a binding without a host name).</summary>
        public static string HostOf(string binding)
        {
            int i = binding.LastIndexOf(':');
            return i < 0 ? "" : binding.Substring(i + 1).Trim();
        }

        public static void StopPool()
        {
            if (Run($"list apppool {Layout.PoolName}").Ok) Run($"stop apppool /apppool.name:{Layout.PoolName}");
        }

        public static void StartPool() => Run($"start apppool /apppool.name:{Layout.PoolName}");

        public static void WriteWebConfig(string root, string module, string dataDir)
        {
            string node = Path.Combine(root, "node", "node.exe");
            string args = "&quot;" + Xml(Path.Combine(root, "app", "server.js")) + "&quot;";
            string logs = Xml(Path.Combine(dataDir, "logs", "iis"));
            string env = $"<environmentVariables><environmentVariable name=\"SPRINT_DESK_DATA\" value=\"{Xml(dataDir)}\" /></environmentVariables>";
            bool ancm = module == "AspNetCoreModuleV2";
            string host = ancm
                ? $"<aspNetCore processPath=\"{Xml(node)}\" arguments=\"{args}\" hostingModel=\"OutOfProcess\" startupTimeLimit=\"60\" stdoutLogEnabled=\"true\" stdoutLogFile=\"{logs}\">{env}</aspNetCore>"
                : $"<httpPlatform processPath=\"{Xml(node)}\" arguments=\"{args}\" startupTimeLimit=\"60\" stdoutLogEnabled=\"true\" stdoutLogFile=\"{logs}\">{env}</httpPlatform>";
            string handler = ancm
                ? "<add name=\"aspNetCore\" path=\"*\" verb=\"*\" modules=\"AspNetCoreModuleV2\" resourceType=\"Unspecified\" />"
                : "<add name=\"httpPlatformHandler\" path=\"*\" verb=\"*\" modules=\"httpPlatformHandler\" resourceType=\"Unspecified\" />";
            File.WriteAllText(Path.Combine(root, "web.config"), $@"<?xml version=""1.0"" encoding=""utf-8""?>
<!-- Written by Sprint Desk Setup, again on every update: change how it runs with Setup (Advanced). -->
<configuration>
  <system.webServer>
    <handlers>
      <clear />
      {handler}
    </handlers>
    {host}
  </system.webServer>
</configuration>
");
        }

        private static string Xml(string s) => s.Replace("&", "&amp;").Replace("\"", "&quot;").Replace("<", "&lt;");

        /// <summary>
        /// The app pool, and the site at http://sprint.localhost. A site already called Sprint Desk (an earlier
        /// install, or one scripts/setup-iis.ps1 made) is pointed here and keeps its other bindings and settings.
        /// </summary>
        public static void Configure(string root, Site existing, Log log)
        {
            if (!Run($"list apppool {Layout.PoolName}").Ok) Must(Run($"add apppool /name:{Layout.PoolName}"), "add the app pool");
            Must(Run($"set apppool {Layout.PoolName} /managedRuntimeVersion:\"\" /startMode:AlwaysRunning /processModel.idleTimeout:00:00:00"), "set up the app pool");
            string binding = $"http/*:80:{Layout.IisHost}";
            string site = Tool.Quote(Layout.SiteName);
            if (existing == null)
            {
                Must(Run($"add site /name:{site} /physicalPath:{Tool.Quote(root)} /bindings:{binding}"), "add the site");
            }
            else
            {
                Must(Run($"set vdir {Tool.Quote(Layout.SiteName + "/")} /physicalPath:{Tool.Quote(root)}"), "point the site here");
                if (!existing.Bindings.Any(b => b.Equals(binding, StringComparison.OrdinalIgnoreCase)))
                    Must(Run($"set site {site} /+bindings.[protocol='http',bindingInformation='*:80:{Layout.IisHost}']"), "add the sprint.localhost binding");
            }
            Must(Run($"set app {Tool.Quote(Layout.SiteName + "/")} /applicationPool:{Layout.PoolName} /preloadEnabled:true"), "give the site its app pool");
            Run($"start site {site}");
            var bindings = new[] { binding }.Concat(existing?.Bindings ?? new List<string>()).Distinct(StringComparer.OrdinalIgnoreCase);
            log.Info("IIS site bindings: " + string.Join(", ", bindings));
        }

        /// <summary>The site and pool, when the site serves this install (never one pointed elsewhere).</summary>
        public static void Remove(string root)
        {
            var site = Find();
            if (site != null && site.Path != null && Installer.Same(site.Path, root)) Run($"delete site {Tool.Quote(Layout.SiteName)}");
            if (Run($"list apppool {Layout.PoolName}").Ok && Find() == null) Run($"delete apppool {Layout.PoolName}");
            try { File.Delete(Path.Combine(root, "web.config")); } catch { }
        }

        private static void Must(Tool.Result r, string what)
        {
            if (!r.Ok) throw new SetupException($"IIS: couldn't {what}: {r.Output}");
        }

        /// <summary>sprint.localhost for tools other than browsers (which resolve *.localhost themselves).</summary>
        public static void AddHostsEntry()
        {
            string hosts = Path.Combine(Tool.System32, "drivers", "etc", "hosts");
            string text = File.Exists(hosts) ? File.ReadAllText(hosts) : "";
            if (Regex.IsMatch(text, @"^\s*127\.0\.0\.1\s+" + Regex.Escape(Layout.IisHost) + @"\s*$", RegexOptions.Multiline | RegexOptions.IgnoreCase)) return;
            File.AppendAllText(hosts, (text.EndsWith("\n") || text.Length == 0 ? "" : "\r\n") + $"127.0.0.1\t{Layout.IisHost}\r\n");
        }
    }

    /// <summary>The Windows service: SprintDesk.exe /service under its own virtual account (NT SERVICE\SprintDesk).</summary>
    internal static class WinService
    {
        public static string Account => @"NT SERVICE\" + Layout.ServiceName;

        public static bool Exists => ServiceController.GetServices().Any(s => s.ServiceName.Equals(Layout.ServiceName, StringComparison.OrdinalIgnoreCase));

        public static void Stop()
        {
            if (!Exists) return;
            using (var sc = new ServiceController(Layout.ServiceName))
            {
                if (sc.Status == ServiceControllerStatus.Stopped) return;
                try { sc.Stop(); } catch { }
                try { sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30)); } catch { }
            }
        }

        public static void Install(string root)
        {
            string bin = Tool.Quote(Tool.Quote(Path.Combine(root, Layout.ExeName)) + " /service");
            string obj = Tool.Quote(Account);
            if (Exists) Must(Tool.Sys("sc.exe", $"config {Layout.ServiceName} binPath= {bin} start= delayed-auto obj= {obj}"), "update the service");
            else Must(Tool.Sys("sc.exe", $"create {Layout.ServiceName} binPath= {bin} start= delayed-auto DisplayName= \"Sprint Desk\" obj= {obj}"), "create the service");
            Tool.Sys("sc.exe", $"description {Layout.ServiceName} \"Sprint Desk, a desk for your Azure DevOps sprint. Installed by Sprint Desk Setup.\"");
            Tool.Sys("sc.exe", $"failure {Layout.ServiceName} reset= 86400 actions= restart/5000/restart/10000/restart/60000");
        }

        public static void Start()
        {
            using (var sc = new ServiceController(Layout.ServiceName))
            {
                if (sc.Status != ServiceControllerStatus.Running) sc.Start();
                sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
            }
        }

        public static void Remove()
        {
            if (!Exists) return;
            Stop();
            Tool.Sys("sc.exe", $"delete {Layout.ServiceName}");
        }

        private static void Must(Tool.Result r, string what)
        {
            if (!r.Ok) throw new SetupException($"Couldn't {what}: {r.Output}");
        }
    }

    /// <summary>Folder permissions (icacls) and the per-user and machine-wide entries Windows lists.</summary>
    internal static class Access
    {
        /// <summary>
        /// The data folder holds the Azure DevOps token, so only SYSTEM, administrators, the installing user and the
        /// account Sprint Desk runs as may open it (ProgramData's usual "Users can read" is removed).
        /// </summary>
        public static void LockDataFolder(string dir, string userSid, string runAs)
        {
            Directory.CreateDirectory(dir);
            var grants = new List<string> { "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F" };
            if (!string.IsNullOrEmpty(userSid)) grants.Add($"*{userSid}:(OI)(CI)M");
            if (!string.IsNullOrEmpty(runAs)) grants.Add(Tool.Quote(runAs + ":(OI)(CI)M"));
            // The folder gets just these; everything in it inherits them.
            var r = Tool.Sys("icacls.exe", $"{Tool.Quote(dir)} /inheritance:r /grant:r {string.Join(" ", grants)} /C /Q");
            if (!r.Ok) throw new SetupException("Couldn't set the data folder's permissions: " + r.Output);
            Tool.Sys("icacls.exe", $"{Tool.Quote(Path.Combine(dir, "*"))} /reset /T /C /Q");
        }

        public static void Grant(string dir, string account, string rights) =>
            Tool.Sys("icacls.exe", $"{Tool.Quote(dir)} /grant {Tool.Quote(account + ":(OI)(CI)" + rights)} /C /Q");
    }

    internal static class Entries
    {
        private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\SprintDesk";
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

        private static RegistryKey Hive(Scope s) => s == Scope.Machine ? Registry.LocalMachine : Registry.CurrentUser;

        /// <summary>The entry in Settings > Apps > Installed apps: Modify opens Setup, Uninstall removes it.</summary>
        public static void AddUninstall(Scope scope, string root, string version)
        {
            using (var key = Hive(scope).CreateSubKey(UninstallKey))
            {
                string exe = Path.Combine(root, Layout.ExeName);
                key.SetValue("DisplayName", "Sprint Desk");
                key.SetValue("DisplayVersion", version ?? "");
                key.SetValue("Publisher", "Sprint Desk");
                key.SetValue("DisplayIcon", exe);
                key.SetValue("InstallLocation", root);
                key.SetValue("UninstallString", Tool.Quote(exe) + " /uninstall");
                key.SetValue("ModifyPath", Tool.Quote(exe) + " /modify");
                key.SetValue("URLInfoAbout", "https://github.com/" + Program.Repo);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("EstimatedSize", (int)(Size(root) / 1024), RegistryValueKind.DWord);
            }
        }

        public static void RemoveUninstall(Scope scope) => Hive(scope).DeleteSubKeyTree(UninstallKey, false);

        public static void SetRunAtSignIn(string root)
        {
            using (var key = Registry.CurrentUser.CreateSubKey(RunKey)) key.SetValue("Sprint Desk", Tool.Quote(Path.Combine(root, Layout.ExeName)) + " /run");
        }

        public static void RemoveRunAtSignIn()
        {
            using (var key = Registry.CurrentUser.OpenSubKey(RunKey, true)) key?.DeleteValue("Sprint Desk", false);
        }

        private static string StartMenu(Scope s) =>
            Environment.GetFolderPath(s == Scope.Machine ? Environment.SpecialFolder.CommonPrograms : Environment.SpecialFolder.Programs);

        /// <summary>The desktop: everyone's for a machine install (the elevated copy may run as another account), else yours.</summary>
        private static string Desktop(Scope s) =>
            Environment.GetFolderPath(s == Scope.Machine ? Environment.SpecialFolder.CommonDesktopDirectory : Environment.SpecialFolder.DesktopDirectory);

        /// <summary>
        /// "Sprint Desk" in the Start menu and/or on the desktop: it opens the page; in console mode it starts the server
        /// in a window first, so that mode always gets the Start menu one.
        /// </summary>
        public static void AddShortcuts(Scope scope, string root, Mode mode, string url, bool startMenu, bool desktop)
        {
            RemoveShortcuts(scope);
            string exe = Path.Combine(root, Layout.ExeName);
            var places = new List<string>();
            if (startMenu || mode == Mode.Console) places.Add(StartMenu(scope));
            if (desktop) places.Add(Desktop(scope));
            if (mode == Mode.Console)
            {
                string cmd = Path.Combine(root, "Sprint Desk.cmd");
                File.WriteAllText(cmd,
                    "@echo off\r\ntitle Sprint Desk\r\n" +
                    $"echo Sprint Desk at {url} - close this window to stop it.\r\n" +
                    $"start \"\" {url}\r\n" +
                    "\"%~dp0node\\node.exe\" \"%~dp0app\\server.js\"\r\n" +
                    "if errorlevel 1 pause\r\n");
                foreach (var dir in places) Link(Path.Combine(dir, "Sprint Desk.lnk"), cmd, exe, "Start Sprint Desk in a console window");
            }
            else
            {
                foreach (var dir in places) File.WriteAllText(Path.Combine(dir, "Sprint Desk.url"), $"[InternetShortcut]\r\nURL={url}\r\nIconFile={exe}\r\nIconIndex=0\r\n");
            }
        }

        public static void RemoveShortcuts(Scope scope)
        {
            foreach (var dir in new[] { StartMenu(scope), Desktop(scope) })
                foreach (var name in new[] { "Sprint Desk.url", "Sprint Desk.lnk" })
                {
                    try { File.Delete(Path.Combine(dir, name)); } catch { }
                }
        }

        private static void Link(string file, string target, string icon, string description)
        {
            var shellType = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(shellType);
            try
            {
                object link = shellType.InvokeMember("CreateShortcut", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { file });
                var t = link.GetType();
                t.InvokeMember("TargetPath", System.Reflection.BindingFlags.SetProperty, null, link, new object[] { target });
                t.InvokeMember("WorkingDirectory", System.Reflection.BindingFlags.SetProperty, null, link, new object[] { Path.GetDirectoryName(target) });
                t.InvokeMember("IconLocation", System.Reflection.BindingFlags.SetProperty, null, link, new object[] { icon + ",0" });
                t.InvokeMember("Description", System.Reflection.BindingFlags.SetProperty, null, link, new object[] { description });
                t.InvokeMember("Save", System.Reflection.BindingFlags.InvokeMethod, null, link, null);
                Marshal.FinalReleaseComObject(link);
            }
            finally
            {
                Marshal.FinalReleaseComObject(shell);
            }
        }

        private static long Size(string dir)
        {
            try
            {
                return new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length);
            }
            catch
            {
                return 0;
            }
        }
    }
}
