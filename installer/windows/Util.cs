using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

namespace SprintDesk.Setup
{
    /// <summary>JSON as dictionaries (install.json, config.json, release.json, the elevated plan).</summary>
    internal static class Json
    {
        private static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        public static Dictionary<string, object> Read(string file)
        {
            try
            {
                return File.Exists(file) ? Parse(File.ReadAllText(file)) : null;
            }
            catch
            {
                return null;
            }
        }

        public static Dictionary<string, object> Parse(string text) => Serializer.Deserialize<Dictionary<string, object>>(text);

        public static void Write(string file, Dictionary<string, object> data)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            File.WriteAllText(file, Pretty(Serializer.Serialize(data)) + "\n", new UTF8Encoding(false));
        }

        public static string Str(Dictionary<string, object> d, string key) => d != null && d.TryGetValue(key, out var v) && v != null ? Convert.ToString(v) : null;

        public static int Int(Dictionary<string, object> d, string key, int fallback = 0) =>
            d != null && d.TryGetValue(key, out var v) && v != null && int.TryParse(Convert.ToString(v), out var n) ? n : fallback;

        public static bool Bool(Dictionary<string, object> d, string key) => d != null && d.TryGetValue(key, out var v) && v is bool b && b;

        private static readonly string[] Readable = { "003c", "003e", "0026", "0027" };

        /// <summary>Two-space indented, so config.json stays readable (JavaScriptSerializer writes one line).</summary>
        private static string Pretty(string json)
        {
            var sb = new StringBuilder();
            int depth = 0;
            bool inString = false;
            for (int i = 0; i < json.Length; i++)
            {
                char c = json[i];
                if (inString)
                {
                    if (c == '\\' && json[i + 1] == 'u' && i + 5 < json.Length && Readable.Contains(json.Substring(i + 2, 4)))
                    {
                        // JavaScriptSerializer writes < > & ' as \u003c and so on; keep them readable.
                        sb.Append((char)Convert.ToInt32(json.Substring(i + 2, 4), 16));
                        i += 5;
                        continue;
                    }
                    sb.Append(c);
                    if (c == '\\') sb.Append(json[++i]);
                    else if (c == '"') inString = false;
                    continue;
                }
                switch (c)
                {
                    case '"':
                        inString = true;
                        sb.Append(c);
                        break;
                    case '{':
                    case '[':
                        bool empty = i + 1 < json.Length && (json[i + 1] == '}' || json[i + 1] == ']');
                        sb.Append(c);
                        if (empty) sb.Append(json[++i]);
                        else sb.Append('\n').Append(' ', ++depth * 2);
                        break;
                    case '}':
                    case ']':
                        sb.Append('\n').Append(' ', --depth * 2).Append(c);
                        break;
                    case ',':
                        sb.Append(",\n").Append(' ', depth * 2);
                        break;
                    case ':':
                        sb.Append(": ");
                        break;
                    default:
                        sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }
    }

    /// <summary>Running Windows' own tools (sc, appcmd, icacls, msiexec, cmd) quietly.</summary>
    internal static class Tool
    {
        public sealed class Result
        {
            public int Code;
            public string Output;
            public bool Ok => Code == 0;
        }

        public static string System32 => Environment.GetFolderPath(Environment.SpecialFolder.System);

        public static Result Run(string file, string arguments, int timeoutMs = 120000)
        {
            var info = new ProcessStartInfo(file, arguments)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
            };
            using (var p = Process.Start(info))
            {
                var output = new StringBuilder();
                p.OutputDataReceived += (s, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
                p.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                if (!p.WaitForExit(timeoutMs))
                {
                    try { p.Kill(); } catch { }
                    return new Result { Code = -1, Output = file + " took too long" };
                }
                p.WaitForExit();
                return new Result { Code = p.ExitCode, Output = output.ToString().Trim() };
            }
        }

        public static Result Sys(string exe, string arguments, int timeoutMs = 120000) => Run(Path.Combine(System32, exe), arguments, timeoutMs);

        /// <summary>Quotes one command-line argument the way CommandLineToArgvW reads it back.</summary>
        public static string Quote(string arg)
        {
            if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return arg;
            var sb = new StringBuilder("\"");
            int slashes = 0;
            foreach (char c in arg)
            {
                if (c == '\\') { slashes++; continue; }
                if (c == '"') sb.Append('\\', slashes * 2 + 1).Append('"');
                else sb.Append('\\', slashes).Append(c);
                slashes = 0;
            }
            return sb.Append('\\', slashes * 2).Append('"').ToString();
        }
    }

    /// <summary>What Setup is doing, for the window (progress, details) and for a log file.</summary>
    internal sealed class Log
    {
        private readonly string _file;
        private readonly Action<string> _status;
        private readonly Action<string> _detail;

        public Log(string file, Action<string> status = null, Action<string> detail = null)
        {
            _file = file;
            _status = status;
            _detail = detail;
            if (_file != null) Directory.CreateDirectory(Path.GetDirectoryName(_file));
        }

        public string File => _file;

        /// <summary>A step, shown as the status line.</summary>
        public void Step(string text)
        {
            Write("# " + text);
            _status?.Invoke(text);
        }

        /// <summary>A detail, shown under Show details.</summary>
        public void Info(string text) => Write(text);

        private void Write(string text)
        {
            _detail?.Invoke(text);
            if (_file == null) return;
            try
            {
                System.IO.File.AppendAllText(_file, DateTime.Now.ToString("HH:mm:ss ") + text + Environment.NewLine);
            }
            catch { }
        }
    }

    /// <summary>A failure Setup explains in its own words (no stack trace).</summary>
    internal sealed class SetupException : Exception
    {
        public SetupException(string message) : base(message) { }
    }
}
