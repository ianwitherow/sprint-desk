using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using Microsoft.Win32;

namespace SprintDesk.Setup
{
    /// <summary>
    /// The Sprint Desk MCP for Claude Code installed in WSL. There it runs this install's mcp.js from the Windows drive
    /// with the distro's own Node (18 or later): session tracking (lib/session-agent.js) reads Linux processes and
    /// ~/.claude, so Windows' node.exe can't stand in. Each distro with Claude Code gets it; the rest are skipped.
    /// </summary>
    internal static class Wsl
    {
        /// <summary>This user's WSL distros, Docker Desktop's own left out. Read from the registry, so none starts.</summary>
        public static List<string> Distros()
        {
            var list = new List<string>();
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Lxss"))
                {
                    if (key == null) return list;
                    foreach (var sub in key.GetSubKeyNames())
                        using (var d = key.OpenSubKey(sub))
                        {
                            string name = d?.GetValue("DistributionName") as string;
                            bool installed = !(d?.GetValue("State") is int state) || state == 1;
                            if (!string.IsNullOrEmpty(name) && installed && !name.StartsWith("docker-desktop", StringComparison.OrdinalIgnoreCase)) list.Add(name);
                        }
                }
            }
            catch (Exception) { }
            return list;
        }

        public static void Register(string root, Log log)
        {
            var distros = Distros();
            if (distros.Count == 0) return;
            log.Step("Installing the Sprint Desk MCP in WSL");
            foreach (var distro in distros)
            {
                var (status, detail) = Run(distro, "add", Path.Combine(root, "app", "mcp.js"), log);
                string where = $"WSL ({distro})";
                // One line per distro in the log, whatever happened; the ones worth acting on go on the last screen too.
                string note = null, line;
                switch (status)
                {
                    case "added": line = $"{where}: installed the Sprint Desk MCP, run by {detail}"; break;
                    case "ok": line = $"{where}: the Sprint Desk MCP was already installed"; break;
                    case "no-claude": line = $"{where}: Claude Code isn't installed there"; break;
                    case "elsewhere":
                        int colon = detail.IndexOf(':');
                        string name = colon > 0 ? detail.Substring(0, colon) : "sprint-desk";
                        string path = colon > 0 ? detail.Substring(colon + 1) : detail;
                        line = note = name == "ado" ? $"Claude Code's \"ado\" MCP in {where} still runs {path}." : $"Claude Code's Sprint Desk MCP in {where} still runs {path}.";
                        break;
                    case "old-node": line = note = $"Claude Code in {where} needs Node 18 or later for the Sprint Desk MCP (it has {(detail == "none" ? "none" : "Node " + detail)})."; break;
                    case "fail": line = note = $"Couldn't install the Sprint Desk MCP in {where}: {detail}"; break;
                    default: line = $"{where}: couldn't check it: {detail}"; break;
                }
                log.Info(line);
                if (note != null) Installer.Notes.Add(note);
            }
        }

        public static void Unregister(string root, Log log)
        {
            var distros = Distros();
            if (distros.Count == 0) return;
            log.Info("Removing the Sprint Desk MCP from Claude Code in WSL");
            foreach (var distro in distros) Run(distro, "remove", Path.Combine(root, "app", "mcp.js"), log);
        }

        /// <summary>Runs Script in `distro`: its answer (added, ok, no-claude, elsewhere, old-node, fail) and what follows it.</summary>
        private static (string status, string detail) Run(string distro, string action, string mcp, Log log)
        {
            var info = new ProcessStartInfo(Path.Combine(Tool.System32, "wsl.exe"), $"-d {Tool.Quote(distro)} -e sh -s -- {action} {Tool.Quote(mcp)}")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                // Where the distro's shell starts, before the script moves home: never a folder with an .nvmrc.
                WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            };
            var output = new StringBuilder();
            try
            {
                using (var p = Process.Start(info))
                {
                    p.OutputDataReceived += (s, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
                    p.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data.Replace("\0", "")); };
                    p.BeginOutputReadLine();
                    p.BeginErrorReadLine();
                    // Bytes, not text: no byte-order mark, and Linux line ends whatever this file was saved with.
                    byte[] script = new UTF8Encoding(false).GetBytes(Script.Replace("\r", ""));
                    p.StandardInput.BaseStream.Write(script, 0, script.Length);
                    p.StandardInput.Close();
                    if (!p.WaitForExit(180000))
                    {
                        try { p.Kill(); } catch { }
                        return ("fail", "it took too long");
                    }
                    p.WaitForExit();
                }
            }
            catch (Exception e)
            {
                return ("error", e.Message);
            }
            string answer = output.ToString().Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.StartsWith("SD:"));
            if (answer == null) return ("error", output.ToString().Trim());
            string rest = answer.Substring(3);
            int at = rest.IndexOf(':');
            return at < 0 ? (rest, "") : (rest.Substring(0, at), rest.Substring(at + 1));
        }

        /// <summary>
        /// Run by sh in the distro, as `sh -s -- add|remove mcp.js` (a Windows path) with this on stdin. Answers in one last line that starts
        /// with SD:. Like Setup's Windows side, it renames an "ado" MCP only when that's a Sprint Desk's, and leaves an MCP
        /// that runs another Sprint Desk copy (a source checkout, say) alone.
        /// </summary>
        private const string Script = @"
# One block, read whole before it runs: the script comes on stdin, which a command in it could otherwise swallow.
{
cd ~ 2>/dev/null
mcp=$(wslpath -u ""$2"" 2>/dev/null)
[ -n ""$mcp"" ] || { echo ""SD:fail:couldn't find $2 in WSL""; exit 0; }
# Claude Code and Node are often on a PATH that shell startup files set (nvm, ~/.local/bin): ask the user's own shell.
shell=$(getent passwd ""$(id -un)"" | cut -d: -f7)
p=$(""${shell:-/bin/sh}"" -lic env </dev/null 2>/dev/null | sed -n 's/^PATH=//p' | tail -n 1)
[ -n ""$p"" ] && PATH=""$p:$PATH""
command -v claude >/dev/null 2>&1 || { echo ""SD:no-claude""; exit 0; }
# What `claude mcp get` says of a server: the mcp.js it runs, and the program it runs it with.
runs() { printf '%s\n' ""$1"" | sed -n 's/^ *Args: *//p' | grep -o '/.*mcp\.js' | head -n 1; }
with() { printf '%s\n' ""$1"" | sed -n 's/^ *Command: *//p' | head -n 1; }
# A Sprint Desk's mcp.js: an install's, a source checkout's, or one that's gone.
ours() { d=$(dirname ""$1""); if [ -f ""$d/server.js"" ] && { [ -f ""$d/../install.json"" ] || [ -f ""$d/lib/ado.js"" ]; }; then return 0; fi; [ ! -e ""$1"" ] && printf '%s' ""$1"" | grep -qi sprint; }
if [ ""$1"" = remove ]; then
  for n in sprint-desk ado; do
    [ ""$(runs ""$(claude mcp get $n 2>/dev/null)"")"" = ""$mcp"" ] && claude mcp remove $n -s user >/dev/null 2>&1
  done
  echo ""SD:removed""; exit 0
fi
old=$(runs ""$(claude mcp get ado 2>/dev/null)"")
if [ -n ""$old"" ] && ours ""$old""; then
  if [ ""$old"" = ""$mcp"" ] || [ ! -e ""$old"" ]; then claude mcp remove ado -s user >/dev/null 2>&1
  else echo ""SD:elsewhere:ado:$old""; exit 0; fi
fi
got=$(claude mcp get sprint-desk 2>/dev/null)
cur=$(runs ""$got"")
if [ -n ""$cur"" ]; then
  if [ ""$cur"" = ""$mcp"" ] && [ -x ""$(with ""$got"")"" ]; then echo ""SD:ok""; exit 0; fi
  if [ ""$cur"" != ""$mcp"" ] && [ -e ""$cur"" ]; then echo ""SD:elsewhere:sprint-desk:$cur""; exit 0; fi
  claude mcp remove sprint-desk -s user >/dev/null 2>&1
fi
node=$(command -v node)
v=$([ -n ""$node"" ] && ""$node"" -p 'process.versions.node.split(""."")[0]' 2>/dev/null)
[ ""${v:-0}"" -ge 18 ] 2>/dev/null || { echo ""SD:old-node:${v:-none}""; exit 0; }
if claude mcp add sprint-desk -s user -- ""$node"" ""$mcp"" >/dev/null 2>&1; then echo ""SD:added:$node""; else echo ""SD:fail:claude mcp add didn't work""; fi
} </dev/null
";
    }
}
