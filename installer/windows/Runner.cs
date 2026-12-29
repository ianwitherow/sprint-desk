using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using System.Threading;

namespace SprintDesk.Setup
{
    /// <summary>
    /// Keeps Sprint Desk's server running, for the Windows service (/service) and the background process started at
    /// sign-in (/run): starts node app\server.js from the install, restarts it if it stops (at once when it asks to
    /// with RestartCode, otherwise after a growing pause), and writes its output to logs\server.log in the data folder.
    /// Node is put in a job object that ends with this process, so it never outlives it holding the port.
    /// </summary>
    internal sealed class Runner
    {
        public const int RestartCode = 75;
        private const long MaxLog = 5 * 1024 * 1024;

        private readonly string _root;
        private readonly object _lock = new object();
        private readonly ManualResetEvent _stopped = new ManualResetEvent(false);
        private Process _node;
        private volatile bool _stopping;
        private StreamWriter _log;
        private readonly IntPtr _job = Job.Create();

        public Runner(string root) => _root = root;

        public void Start() => new Thread(Loop) { IsBackground = true, Name = "Sprint Desk server" }.Start();

        public void Stop()
        {
            _stopping = true;
            lock (_lock)
            {
                try { if (_node != null && !_node.HasExited) _node.Kill(); } catch { }
            }
            _stopped.WaitOne(10000);
        }

        private void Loop()
        {
            int pause = 2;
            try
            {
                while (!_stopping)
                {
                    var started = DateTime.UtcNow;
                    int code = RunOnce();
                    if (_stopping) break;
                    if (code == RestartCode) { pause = 2; continue; }
                    // Quick failures back off (2 s up to a minute); a run that lasted a while starts again soon.
                    pause = DateTime.UtcNow - started > TimeSpan.FromMinutes(2) ? 2 : Math.Min(pause * 2, 60);
                    Write($"Sprint Desk stopped (exit code {code}); starting again in {pause} s");
                    for (int i = 0; i < pause * 10 && !_stopping; i++) Thread.Sleep(100);
                }
            }
            catch (Exception ex)
            {
                Write("Runner failed: " + ex);
            }
            finally
            {
                _log?.Dispose();
                _stopped.Set();
            }
        }

        private int RunOnce()
        {
            var installed = Installed.Read(_root);
            string node = Path.Combine(_root, "node", "node.exe");
            string app = Path.Combine(_root, "app");
            OpenLog(installed?.DataDir);
            var info = new ProcessStartInfo(node, Tool.Quote(Path.Combine(app, "server.js")))
            {
                WorkingDirectory = _root,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            if (installed?.DataDir != null) info.EnvironmentVariables["SPRINT_DESK_DATA"] = installed.DataDir;
            Process p;
            lock (_lock)
            {
                if (_stopping) return 0;
                p = _node = Process.Start(info);
                Job.Add(_job, p);
            }
            p.OutputDataReceived += (s, e) => { if (e.Data != null) Write(e.Data); };
            p.ErrorDataReceived += (s, e) => { if (e.Data != null) Write(e.Data); };
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            p.WaitForExit();
            int code = p.ExitCode;
            lock (_lock) _node = null;
            p.Dispose();
            return code;
        }

        private void OpenLog(string dataDir)
        {
            if (_log != null || dataDir == null) return;
            try
            {
                string dir = Path.Combine(dataDir, "logs");
                Directory.CreateDirectory(dir);
                string file = Path.Combine(dir, "server.log");
                if (File.Exists(file) && new FileInfo(file).Length > MaxLog) File.Copy(file, file + ".1", true);
                _log = new StreamWriter(new FileStream(file, File.Exists(file) && new FileInfo(file).Length > MaxLog ? FileMode.Create : FileMode.Append, FileAccess.Write, FileShare.ReadWrite), new UTF8Encoding(false)) { AutoFlush = true };
            }
            catch { }
        }

        private void Write(string line)
        {
            lock (_lock)
            {
                try { _log?.WriteLine(line); } catch { }
            }
        }

        /// <summary>The background process started at sign-in: runs until signed out, or until Setup asks it to stop.</summary>
        public static int RunInBackground(string root)
        {
            using (var single = new Mutex(true, @"Local\SprintDeskRunner", out bool first))
            {
                if (!first) return 0;
                using (var stop = new EventWaitHandle(false, EventResetMode.AutoReset, StopEventName))
                {
                    var runner = new Runner(root);
                    runner.Start();
                    stop.WaitOne();
                    runner.Stop();
                }
            }
            return 0;
        }

        public const string StopEventName = @"Local\SprintDeskRunner.Stop";

        /// <summary>Asks this user's background process to stop; true once it has (or none was running).</summary>
        public static bool StopBackground(int waitMs = 15000)
        {
            try
            {
                using (var stop = EventWaitHandle.OpenExisting(StopEventName)) stop.Set();
            }
            catch (WaitHandleCannotBeOpenedException)
            {
                return true;
            }
            var until = DateTime.UtcNow.AddMilliseconds(waitMs);
            while (DateTime.UtcNow < until)
            {
                try
                {
                    using (Mutex.OpenExisting(@"Local\SprintDeskRunner")) { }
                }
                catch (WaitHandleCannotBeOpenedException)
                {
                    return true;
                }
                Thread.Sleep(200);
            }
            return false;
        }

        /// <summary>Starts this user's background process (as the user, from Setup or at sign-in).</summary>
        public static void StartBackground(string root) =>
            // Through the shell, so it inherits none of Setup's handles (a caller waiting on Setup's output would wait on it too).
            Process.Start(new ProcessStartInfo(Path.Combine(root, Layout.ExeName), "/run") { UseShellExecute = true, WorkingDirectory = root })?.Dispose();
    }

    /// <summary>The Windows service: SprintDesk.exe /service.</summary>
    internal sealed class Service : ServiceBase
    {
        private Runner _runner;

        public Service()
        {
            ServiceName = Layout.ServiceName;
            CanStop = true;
            CanShutdown = true;
        }

        protected override void OnStart(string[] args)
        {
            _runner = new Runner(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'));
            _runner.Start();
        }

        protected override void OnStop() => _runner?.Stop();

        protected override void OnShutdown() => _runner?.Stop();
    }

    /// <summary>A job object whose processes end when its last handle closes (this process exiting).</summary>
    internal static class Job
    {
        public static IntPtr Create()
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return job;
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            // KILL_ON_JOB_CLOSE, and SILENT_BREAKAWAY_OK: only node is in the job, not what it starts (git, an update's Setup).
            info.BasicLimitInformation.LimitFlags = 0x2000 | 0x1000;
            int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                if (!SetInformationJobObject(job, 9 /* JobObjectExtendedLimitInformation */, ptr, (uint)size)) throw new Win32Exception();
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
            return job;
        }

        public static void Add(IntPtr job, Process p)
        {
            if (job != IntPtr.Zero) AssignProcessToJobObject(job, p.Handle);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    }
}
