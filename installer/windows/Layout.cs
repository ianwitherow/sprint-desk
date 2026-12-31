using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;

namespace SprintDesk.Setup
{
    /// <summary>
    /// How Sprint Desk runs. Sign-in and Console install for this user alone (no admin rights); IIS and the service
    /// install for the machine.
    /// </summary>
    internal enum Mode { SignIn, Service, Iis, Console }

    internal enum Scope { User, Machine }

    internal static class Modes
    {
        public static string Id(Mode m) => m == Mode.SignIn ? "signin" : m == Mode.Service ? "service" : m == Mode.Iis ? "iis" : "console";

        public static Mode? Parse(string id)
        {
            switch ((id ?? "").Trim().ToLowerInvariant())
            {
                case "signin": case "login": case "startup": return Mode.SignIn;
                case "service": return Mode.Service;
                case "iis": return Mode.Iis;
                case "console": return Mode.Console;
                default: return null;
            }
        }

        public static Scope ScopeOf(Mode m) => m == Mode.Service || m == Mode.Iis ? Scope.Machine : Scope.User;

        /// <summary>"It starts when you sign in" and so on.</summary>
        public static string Describe(Mode m) =>
            m == Mode.SignIn ? "starts when you sign in" : m == Mode.Service ? "runs as a Windows service" : m == Mode.Iis ? "runs in IIS" : "runs in a console window from the Start menu";
    }

    /// <summary>Where an install's parts live.</summary>
    internal static class Layout
    {
        public const string Name = "Sprint Desk";
        public const string ServiceName = "SprintDesk";
        public const string SiteName = "Sprint Desk";
        public const string PoolName = "SprintDesk";
        public const string IisHost = "sprint.localhost";
        public const string ExeName = "SprintDesk.exe";
        public const int DefaultPort = 5179;

        private static string LocalAppData => Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

        /// <summary>Program Files\Sprint Desk, or for this user %LocalAppData%\Programs\Sprint Desk.</summary>
        public static string Root(Scope s) =>
            s == Scope.Machine ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Name) : Path.Combine(LocalAppData, "Programs", Name);

        /// <summary>Settings, the token and personal data: ProgramData\Sprint Desk, or %LocalAppData%\Sprint Desk.</summary>
        public static string Data(Scope s) =>
            s == Scope.Machine ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), Name) : Path.Combine(LocalAppData, Name);

        /// <summary>
        /// Where a new install is reached: http://sprint.localhost, or with the port when it isn't IIS. Browsers resolve
        /// *.localhost themselves, and the name keeps Sprint Desk's saved choices apart from anything else on localhost.
        /// </summary>
        public static string Url(Mode m, int port) => m == Mode.Iis ? "http://" + IisHost : $"http://{IisHost}:{port}";

        /// <summary>The host name in an address, or null.</summary>
        public static string HostOf(string url) => Uri.TryCreate(url ?? "", UriKind.Absolute, out var u) ? u.Host : null;

        /// <summary>
        /// A name a no-admin install can be reached at without a hosts entry: localhost, or a name ending in .localhost
        /// (browsers resolve those themselves, and the server answers to them).
        /// </summary>
        public static bool LocalName(string host) =>
            host != null && Regex.IsMatch(host, @"^(localhost|([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+localhost)$", RegexOptions.IgnoreCase);

        public static string SetupLogs => Path.Combine(Path.GetTempPath(), "Sprint Desk Setup");
    }

    /// <summary>An install, from its install.json (beside app\; the server reads it too, lib/config.js).</summary>
    internal sealed class Installed
    {
        public string Root;
        public Mode Mode;
        public Scope Scope;
        public int Port;
        public string Url;
        public string DataDir;
        public string Version;
        public string Node;
        public string InstalledAt;
        /// <summary>Whether Setup installs the Sprint Desk MCP for Claude Code (asked beside the shortcuts; updates keep the answer).</summary>
        public bool Mcp = true;
        /// <summary>And in each WSL distro with Claude Code (asked beside it).</summary>
        public bool McpWsl = true;
        /// <summary>Where Setup put shortcuts (asked under the modes; updates keep the answer).</summary>
        public bool StartMenu = true;
        public bool Desktop;

        public static Installed Read(string root)
        {
            var d = Json.Read(Path.Combine(root, "install.json"));
            if (Json.Str(d, "app") != "sprint-desk") return null;
            var mode = Modes.Parse(Json.Str(d, "mode")) ?? Mode.SignIn;
            var pkg = Json.Read(Path.Combine(root, "app", "package.json"));
            return new Installed
            {
                Root = root,
                Mode = mode,
                Scope = Modes.ScopeOf(mode),
                Port = Json.Int(d, "port", Layout.DefaultPort),
                Url = Json.Str(d, "url") ?? (mode == Mode.Iis ? Layout.Url(mode, 80) : "http://localhost:" + Json.Int(d, "port", Layout.DefaultPort)),
                DataDir = Json.Str(d, "dataDir"),
                Version = Json.Str(pkg, "version") ?? Json.Str(d, "version"),
                Node = Json.Str(d, "node"),
                InstalledAt = Json.Str(d, "installedAt"),
                Mcp = !(d.TryGetValue("mcp", out var mcp) && mcp is bool b && !b),
                McpWsl = !(d.TryGetValue("mcpWsl", out var wsl) && wsl is bool w && !w),
                // Installs from before these were asked had the Start menu shortcut only.
                StartMenu = !(d.TryGetValue("startMenu", out var menu) && menu is bool m && !m),
                Desktop = Json.Bool(d, "desktop"),
            };
        }

        /// <summary>This computer's install: for this user, or for the machine (the one updated last when both exist).</summary>
        public static Installed Find()
        {
            var found = new[] { Read(Layout.Root(Scope.User)), Read(Layout.Root(Scope.Machine)) }.Where(i => i != null).ToList();
            return found.OrderByDescending(i => File.GetLastWriteTimeUtc(Path.Combine(i.Root, "install.json"))).FirstOrDefault();
        }

        public void Write(string nodeVersion)
        {
            var d = new Dictionary<string, object>
            {
                ["app"] = "sprint-desk",
                ["mode"] = Modes.Id(Mode),
                ["scope"] = Scope == Scope.Machine ? "machine" : "user",
                ["port"] = Port,
                ["url"] = Url,
                ["dataDir"] = DataDir,
                ["version"] = Version,
                ["node"] = nodeVersion,
                ["mcp"] = Mcp,
                ["mcpWsl"] = McpWsl,
                ["startMenu"] = StartMenu,
                ["desktop"] = Desktop,
                ["installedAt"] = InstalledAt ?? DateTime.UtcNow.ToString("o"),
                ["updatedAt"] = DateTime.UtcNow.ToString("o"),
            };
            Json.Write(Path.Combine(Root, "install.json"), d);
        }
    }

    /// <summary>The app this Setup carries (payload.zip, from release/stage): its version and the Node.js it runs on.</summary>
    internal static class Payload
    {
        private static Dictionary<string, object> _release;

        public static Stream Open() => Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip");

        private static Dictionary<string, object> Release
        {
            get
            {
                if (_release != null) return _release;
                using (var zip = new ZipArchive(Open(), ZipArchiveMode.Read))
                using (var reader = new StreamReader(zip.GetEntry("app/release.json").Open()))
                    return _release = Json.Parse(reader.ReadToEnd());
            }
        }

        public static string Version => Json.Str(Release, "version");
        public static string Repo => Json.Str(Release, "repo");
        public static string Node => Json.Str(Release, "node");

        /// <summary>Unpacks the app into a new folder (its entries are app/...).</summary>
        public static void Extract(string folder)
        {
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
            Directory.CreateDirectory(folder);
            string full = Path.GetFullPath(folder) + Path.DirectorySeparatorChar;
            using (var zip = new ZipArchive(Open(), ZipArchiveMode.Read))
            {
                foreach (var entry in zip.Entries)
                {
                    string name = entry.FullName.Replace('\\', '/');
                    if (!name.StartsWith("app/")) continue;
                    string target = Path.GetFullPath(Path.Combine(folder, name.Substring(4)));
                    if (!target.StartsWith(full, StringComparison.OrdinalIgnoreCase)) continue;
                    if (name.EndsWith("/")) { Directory.CreateDirectory(target); continue; }
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    entry.ExtractToFile(target, true);
                }
            }
        }
    }

    /// <summary>Comparing major.minor.patch versions.</summary>
    internal static class Versions
    {
        public static int Compare(string a, string b)
        {
            int[] Parse(string v) => (v ?? "0").TrimStart('v').Split('-')[0].Split('.').Select(x => int.TryParse(x, out var n) ? n : 0).Concat(new[] { 0, 0, 0 }).Take(3).ToArray();
            var x1 = Parse(a);
            var y1 = Parse(b);
            for (int i = 0; i < 3; i++) if (x1[i] != y1[i]) return x1[i].CompareTo(y1[i]);
            return 0;
        }
    }
}
