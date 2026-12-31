using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Places = SprintDesk.Setup.Layout;

namespace SprintDesk.Setup
{
    /// <summary>
    /// Setup's window. With Sprint Desk installed it opens on one button (Update, Reinstall or Go back), with
    /// Advanced for changing how it runs and Uninstall; otherwise it asks how Sprint Desk should run.
    /// </summary>
    internal sealed class SetupForm : Form
    {
        public const string Title = "Sprint Desk Setup";

        private static readonly Color Bg = ColorTranslator.FromHtml("#fcf8f3");
        private static readonly Color Card = Color.White;
        private static readonly Color Line = ColorTranslator.FromHtml("#e7ded3");
        private static readonly Color Ink = ColorTranslator.FromHtml("#221c18");
        private static readonly Color Muted = ColorTranslator.FromHtml("#6e645c");
        private static readonly Color Accent = ColorTranslator.FromHtml("#ff6b2c");
        private static readonly Color AccentDark = ColorTranslator.FromHtml("#e85a1d");
        private static readonly Color AccentSoft = ColorTranslator.FromHtml("#fff3ec");
        private static readonly Color LinkInk = ColorTranslator.FromHtml("#b8440f");
        private static readonly Color Danger = ColorTranslator.FromHtml("#b42318");

        private const int W = 600, Header = 96, Footer = 68, Pad = 28;

        private readonly Args _args;
        private Installed _installed;
        private readonly bool _iis;
        private readonly string _checkout;
        private readonly float _k;

        private readonly Label _subtitle;
        private readonly Panel _body;
        private readonly Panel _footer;
        private readonly RoundButton _primary, _secondary;
        private readonly LinkLabel _link1, _link2;
        private readonly Timer _timer = new Timer { Interval = 1000 };

        private Mode _mode = Mode.SignIn;
        private int _port = Places.DefaultPort;
        private string _host = Places.IisHost;
        private string _import;
        private bool _mcp = true;
        private bool _mcpWsl = true;
        // Whether this user has a WSL distro, for the MCP's Also in WSL box.
        private readonly bool _wsl = Wsl.Distros().Count > 0;
        private bool _startMenu = true;
        private bool _desktop;
        private bool _more;
        private bool _deleteData;
        private bool _busy;
        private bool _hasPrimary;
        private bool _detailsOpen;
        private int _closeIn;
        private Plan _lastPlan;
        private readonly StringBuilder _logText = new StringBuilder();
        private TextBox _details;
        private Label _status;

        public SetupForm(Args args) : this(args, args["root"] != null ? Installed.Read(args["root"]) : Installed.Find(), Iis.Installed, DetectCheckout()) { }

        private SetupForm(Args args, Installed installed, bool iis, string checkout)
        {
            _args = args;
            _installed = installed;
            _iis = iis;
            _checkout = checkout;
            _import = checkout;
            using (var g = CreateGraphics()) _k = g.DpiX / 96f;

            Text = Title;
            Font = new Font("Segoe UI", 9.75f);
            BackColor = Bg;
            ForeColor = Ink;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.None;
            ClientSize = new Size(S(W), S(Header + 300 + Footer));
            using (var ico = Resource("SprintDesk.ico")) Icon = new Icon(ico);

            var logo = new PictureBox { Image = Image.FromStream(Resource("logo.png")), SizeMode = PictureBoxSizeMode.Zoom, Bounds = new Rectangle(S(Pad), S(26), S(44), S(44)) };
            var title = new Label { Text = "Sprint Desk", Font = new Font("Segoe UI Semibold", 15f), AutoSize = true, Location = new Point(S(Pad + 58), S(22)), ForeColor = Ink };
            _subtitle = new Label { Font = new Font("Segoe UI", 9.75f), AutoSize = true, Location = new Point(S(Pad + 60), S(52)), ForeColor = Muted };
            var rule = new Panel { BackColor = Line, Bounds = new Rectangle(0, S(Header) - 1, S(W), 1), Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
            _body = new Panel { Bounds = new Rectangle(S(Pad), S(Header + 22), S(W - 2 * Pad), ClientSize.Height - S(Header + 22 + Footer)), Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right };
            _footer = new Panel { Dock = DockStyle.Bottom, Height = S(Footer), BackColor = Bg };
            _primary = new RoundButton(true, _k) { Anchor = AnchorStyles.Right | AnchorStyles.Top };
            _secondary = new RoundButton(false, _k) { Anchor = AnchorStyles.Right | AnchorStyles.Top };
            _link1 = MakeLink();
            _link2 = MakeLink();
            _footer.Controls.AddRange(new Control[] { _primary, _secondary, _link1, _link2 });
            Controls.AddRange(new Control[] { logo, title, _subtitle, rule, _body, _footer });

            _primary.Click += (s, e) => _primaryAction?.Invoke();
            _secondary.Click += (s, e) => _secondaryAction?.Invoke();
            _link1.LinkClicked += (s, e) => _link1Action?.Invoke();
            _link2.LinkClicked += (s, e) => _link2Action?.Invoke();
            _timer.Tick += (s, e) => CountDown();
            FormClosing += (s, e) => { if (_busy) e.Cancel = true; };

            if (_installed != null)
            {
                _mode = _installed.Mode;
                _port = _installed.Port;
                if (_installed.Mode != Mode.Iis) _host = Places.HostOf(_installed.Url) ?? Places.IisHost;
                _mcp = _installed.Mcp;
                _mcpWsl = _installed.McpWsl;
                _startMenu = _installed.StartMenu;
                _desktop = _installed.Desktop;
                _import = null;
            }
            else if (!_iis)
            {
                _mode = Mode.SignIn;
            }

            if (args.Has("uninstall") && _installed != null) ShowUninstall();
            else if (args.Has("modify") && _installed != null) ShowChoose();
            else if (_installed != null) ShowInstalled();
            else ShowChoose();
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            // Started by Sprint Desk's own Update button: go straight on.
            if (_args.Has("update") && _installed != null && !_busy) StartInstall();
        }

        private Action _primaryAction, _secondaryAction, _link1Action, _link2Action;

        // --- Screens

        /// <summary>Sprint Desk is installed: one button to update (or reinstall, or go back), Advanced and Uninstall beside it.</summary>
        private void ShowInstalled()
        {
            Reset();
            int cmp = Versions.Compare(Payload.Version, _installed.Version);
            _subtitle.Text = $"Setup for version {Payload.Version}";
            string heading = cmp > 0 ? $"Update to {Payload.Version}" : cmp == 0 ? $"Sprint Desk {Payload.Version} is installed" : $"Go back to {Payload.Version}?";
            int y = Heading(heading, 0);
            string where = $"It {Modes.Describe(_installed.Mode)} at {_installed.Url}.";
            y = Para(cmp == 0 ? where : $"You have {_installed.Version}. {where}", y + S(6), Muted);
            if (cmp != 0) y = Para("Sprint Desk stops for a moment; open pages will offer to reload.", y + S(14), Muted);
            Buttons(cmp > 0 ? "Update" : cmp == 0 ? "Reinstall" : "Go back", StartInstall, "Cancel", Close, NeedsAdmin(_installed.Mode));
            Links("Advanced", ShowChoose, "Uninstall", ShowUninstall);
            AcceptButton = _primary;
            Fit(y / _k);
        }

        /// <summary>How it runs: the first screen of a new install, and Advanced.</summary>
        private void ShowChoose()
        {
            Reset();
            _subtitle.Text = $"Setup for version {Payload.Version}";
            int y = Heading("How should Sprint Desk run?", 0) + S(12);
            var cards = new List<ModeCard>();
            CheckBox menuBox = null;
            void Add(Mode m, string heading, string detail, bool usable, bool recommended)
            {
                var card = new ModeCard(_k)
                {
                    Mode = m,
                    Heading = heading,
                    Detail = detail,
                    Usable = usable,
                    Recommended = recommended,
                    Selected = m == _mode,
                    Bounds = new Rectangle(0, y, _body.Width, S(54)),
                    Font = Font,
                };
                card.Click += (s, e) =>
                {
                    if (!card.Usable) return;
                    _mode = card.Mode;
                    foreach (var c in cards) { c.Selected = c == card; c.Invalidate(); }
                    _primary.Shield = NeedsAdmin(_mode);
                    _primary.Invalidate();
                    ShowMenuBox(menuBox);
                    if (_more) ShowChooseKeep();
                };
                cards.Add(card);
                _body.Controls.Add(card);
                y += S(62);
            }
            Add(Mode.SignIn, "When I sign in", "Runs in the background for you. No admin rights needed.", true, true);
            Add(Mode.Service, "Windows service", "Runs for everyone on this PC, from startup. Needs admin.", true, false);
            Add(Mode.Iis, "IIS", _iis ? $"At http://{Places.IisHost}, served by IIS. Needs admin." : "IIS isn't installed on this PC.", _iis, false);
            Add(Mode.Console, "Console window", "Start it from the Start menu; closing the window stops it.", true, false);

            menuBox = new CheckBox { Text = "Start menu shortcut", AutoSize = true, Location = new Point(0, y + S(2)), ForeColor = Ink };
            ShowMenuBox(menuBox);
            menuBox.CheckedChanged += (s, e) => { if (menuBox.Enabled) _startMenu = menuBox.Checked; };
            var desk = new CheckBox { Text = "Desktop shortcut", Checked = _desktop, AutoSize = true, Location = new Point(S(190), y + S(2)), ForeColor = Ink };
            desk.CheckedChanged += (s, e) => _desktop = desk.Checked;
            var mcp = new CheckBox { Text = "Install Sprint Desk MCP", Checked = _mcp, AutoSize = true, Location = new Point(S(360), y + S(2)), ForeColor = Ink };
            _body.Controls.Add(menuBox);
            _body.Controls.Add(desk);
            _body.Controls.Add(mcp);
            y += S(30);
            if (_wsl)
            {
                // Under the MCP box, lined up with its text: Claude Code in WSL runs it with Linux's Node (Wsl).
                var wsl = new CheckBox { Text = "Also in WSL", Checked = _mcpWsl, Enabled = _mcp, AutoSize = true, Location = new Point(S(378), y - S(4)), ForeColor = Ink };
                wsl.CheckedChanged += (s, e) => { if (wsl.Enabled) _mcpWsl = wsl.Checked; };
                mcp.CheckedChanged += (s, e) => wsl.Enabled = mcp.Checked;
                _body.Controls.Add(wsl);
                y += S(24);
            }
            mcp.CheckedChanged += (s, e) => _mcp = mcp.Checked;

            if (_more) y = MoreOptions(y + S(6));

            string action = _installed == null ? "Install" : Versions.Compare(Payload.Version, _installed.Version) > 0 ? "Update" : Versions.Compare(Payload.Version, _installed.Version) == 0 ? "Reinstall" : "Go back";
            Buttons(action, StartInstall, "Cancel", _installed != null ? (Action)ShowInstalled : Close, NeedsAdmin(_mode));
            if (_installed == null) Links(_more ? "Fewer options" : "More options", () => { _more = !_more; ShowChoose(); }, null, null);
            else Links(_more ? "Fewer options" : "More options", () => { _more = !_more; ShowChoose(); }, "Uninstall", ShowUninstall);
            AcceptButton = _primary;
            Fit(y / _k + 4);
        }

        /// <summary>A console window starts from its Start menu shortcut, so that mode keeps it (ticked and greyed).</summary>
        private void ShowMenuBox(CheckBox box)
        {
            if (box == null) return;
            box.Enabled = _mode != Mode.Console;
            box.Checked = _startMenu || _mode == Mode.Console;
        }

        private void ShowChooseKeep()
        {
            ShowChoose();
        }

        /// <summary>Port, and where settings come from.</summary>
        private int MoreOptions(int y)
        {
            if (_mode != Mode.Iis)
            {
                // http:// [host] : [port]. An update starts from the address it had (Plan.For).
                _body.Controls.Add(new Label { Text = "Address", AutoSize = true, Location = new Point(0, y + S(4)), ForeColor = Ink });
                _body.Controls.Add(new Label { Text = "http://", AutoSize = true, Location = new Point(S(96), y + S(4)), ForeColor = Muted });
                var host = new TextBox { Text = _host, Bounds = new Rectangle(S(140), y, S(200), S(26)), BorderStyle = BorderStyle.FixedSingle };
                host.TextChanged += (s, e) => _host = host.Text.Trim();
                _body.Controls.Add(host);
                _body.Controls.Add(new Label { Text = ":", AutoSize = true, Location = new Point(S(344), y + S(4)), ForeColor = Muted });
                var port = new TextBox { Text = _port.ToString(), Bounds = new Rectangle(S(356), y, S(64), S(26)), BorderStyle = BorderStyle.FixedSingle };
                port.TextChanged += (s, e) => { if (int.TryParse(port.Text, out var p)) _port = p; };
                _body.Controls.Add(port);
                y += S(32);
                y = Para("localhost, or any name ending in .localhost.", y, Muted, 8.75f) + S(10);
            }
            _body.Controls.Add(new Label { Text = "Settings from", AutoSize = true, Location = new Point(0, y + S(4)), ForeColor = Ink });
            var from = new TextBox { Text = _import ?? "", Bounds = new Rectangle(S(96), y, _body.Width - S(96 + 92), S(26)), BorderStyle = BorderStyle.FixedSingle };
            from.TextChanged += (s, e) => _import = from.Text.Trim().Length > 0 ? from.Text.Trim() : null;
            var browse = new RoundButton(false, _k) { Text = "Browse...", Bounds = new Rectangle(_body.Width - S(84), y - S(1), S(84), S(28)) };
            browse.Click += (s, e) =>
            {
                using (var dlg = new FolderBrowserDialog { Description = "A Sprint Desk folder with config.json", ShowNewFolderButton = false })
                    if (dlg.ShowDialog(this) == DialogResult.OK) from.Text = dlg.SelectedPath;
            };
            _body.Controls.Add(from);
            _body.Controls.Add(browse);
            y += S(32);
            return Para(_installed == null ? "A Sprint Desk folder to bring settings and data from (optional)." : "Brings over only what's missing here.", y, Muted, 8.75f) + S(8);
        }

        private void ShowUninstall()
        {
            Reset();
            _subtitle.Text = $"Version {_installed.Version}";
            int y = Heading("Uninstall Sprint Desk?", 0);
            y = Para($"It {Modes.Describe(_installed.Mode)} at {_installed.Url}.", y + S(6), Muted);
            var del = new CheckBox { Text = "Also delete settings and data", Checked = _deleteData, AutoSize = true, Location = new Point(0, y + S(18)), ForeColor = Ink };
            del.CheckedChanged += (s, e) => _deleteData = del.Checked;
            _body.Controls.Add(del);
            y = Para($"Your token, notes and timesheet, in {_installed.DataDir}", y + S(44), Muted, 8.75f, S(20));
            Buttons("Uninstall", StartUninstall, "Cancel", ShowInstalled, NeedsAdmin(_installed.Mode));
            Fit(y / _k);
        }

        private void ShowProgress(string heading)
        {
            Reset();
            int y = Heading(heading, 0);
            _status = new Label { AutoSize = false, Bounds = new Rectangle(0, y + S(8), _body.Width, S(22)), ForeColor = Muted, Text = "Starting" };
            _body.Controls.Add(_status);
            var bar = new ProgressBar { Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 30, Bounds = new Rectangle(0, y + S(36), _body.Width, S(6)) };
            _body.Controls.Add(bar);
            AddDetails(y + S(58), false);
            Buttons(null, null, "Close", Close, false);
            _secondary.Enabled = false;
            Links("Show details", ToggleDetails, null, null);
            Fit((y + S(42)) / _k);
        }

        private void ShowDone(Plan plan)
        {
            Reset();
            bool update = plan.Previous != null;
            _subtitle.Text = $"Version {Payload.Version}";
            int y = Heading(update ? $"Updated to {Payload.Version}" : $"Sprint Desk {Payload.Version} is ready", 0);
            bool moved = update && !string.Equals(plan.Previous.Url, plan.Url, StringComparison.OrdinalIgnoreCase);
            if (update && plan.Previous.Mode != plan.Mode) y = Para($"It now {Modes.Describe(plan.Mode)} at {plan.Url}.", y + S(6), Muted);
            // A new address is a new place to the browser: its saved theme and views stay with the old one.
            else if (moved) y = Para($"It's now at {plan.Url}. Your browser keeps the theme and views per address, so set them again there.", y + S(6), Muted);
            else if (update) y = Para("Open pages will offer to reload.", y + S(6), Muted);
            else y = Para($"It {Modes.Describe(plan.Mode)} at {plan.Url}.", y + S(6), Muted);
            foreach (var note in Installer.Notes) y = Para("- " + note, y + S(8), Ink, 9f);
            AddDetails(y + S(18), false);
            Buttons("Open Sprint Desk", () => Open(plan.Url), "Close", Close, false);
            Links("Show details", ToggleDetails, null, null);
            AcceptButton = _primary;
            Fit(y / _k);
            if (update && !moved && Installer.Notes.Count == 0 && plan.Previous.Mode == plan.Mode)
            {
                _closeIn = 8;
                CountDown();
                _timer.Start();
            }
        }

        private void ShowUninstalled(Plan plan)
        {
            Reset();
            _subtitle.Text = "";
            int y = Heading("Sprint Desk was uninstalled", 0);
            if (!plan.DeleteData) y = Para($"Settings and data are still in {plan.Previous.DataDir}.", y + S(6), Muted);
            foreach (var note in Installer.Notes) y = Para("- " + note, y + S(8), Ink, 9f);
            AddDetails(y + S(18), false);
            Buttons(null, null, "Close", Close, false);
            Links("Show details", ToggleDetails, null, null);
            Fit(y / _k);
        }

        private void ShowError(string message, Action retry)
        {
            Reset();
            int y = Heading("Setup couldn't finish", 0);
            y = Para(message, y + S(6), Danger);
            AddDetails(y + S(16), true);
            Buttons("Try again", retry, "Close", Close, false);
            Links("Hide details", ToggleDetails, "Open the log", () => { if (_logFile != null) Open(_logFile); });
            Fit((_details.Top + S(160)) / _k);
        }

        // --- Doing it

        private string _logFile;

        private Log NewLog()
        {
            _logText.Clear();
            Directory.CreateDirectory(Places.SetupLogs);
            _logFile = Path.Combine(Places.SetupLogs, "setup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".log");
            return new Log(_logFile,
                status => BeginInvoke((Action)(() => { if (_status != null) _status.Text = status; Append("> " + status); })),
                detail => { if (!detail.StartsWith("# ")) BeginInvoke((Action)(() => Append(detail))); });
        }

        private void Append(string line)
        {
            _logText.AppendLine(line);
            if (_details != null && !_details.IsDisposed) _details.AppendText(line + Environment.NewLine);
        }

        private void StartInstall()
        {
            if (_mode != Mode.Iis)
            {
                bool ours = _installed != null && _installed.Mode != Mode.Iis && _installed.Port == _port;
                if (_port < 1024 || _port > 65535) { Warn("The port must be between 1024 and 65535."); return; }
                if (!Places.LocalName(_host)) { Warn("The address must be localhost or end in .localhost."); return; }
                if (!ours && !Installer.PortFree(_port)) { Warn($"Port {_port} is in use. Choose another under More options."); return; }
            }
            if (_import != null && !File.Exists(Path.Combine(_import, "config.json"))) { Warn($"{_import} has no config.json."); return; }
            var plan = Plan.For(_mode, _installed);
            plan.Port = _port;
            plan.Host = _host.ToLowerInvariant();
            plan.ImportFrom = _import;
            plan.Mcp = _mcp;
            plan.McpWsl = _mcpWsl;
            plan.StartMenu = _startMenu;
            plan.Desktop = _desktop;
            plan.TakeOver = _import != null && Installer.Same(_import, _checkout) ? _checkout : null;
            _lastPlan = plan;
            ShowProgress(_installed == null ? "Installing Sprint Desk" : Versions.Compare(Payload.Version, _installed.Version) > 0 ? $"Updating to {Payload.Version}" : $"Installing {Payload.Version}");
            Run(() => Installer.Install(plan, _log), () =>
            {
                _installed = Installed.Read(plan.Root);
                ShowDone(plan);
                if (plan.Previous == null) Open(plan.Url);
            }, StartInstall);
        }

        private void StartUninstall()
        {
            var plan = Plan.For(_installed.Mode, _installed);
            plan.Uninstall = true;
            plan.DeleteData = _deleteData;
            ShowProgress("Uninstalling Sprint Desk");
            Run(() => Installer.Uninstall(plan, _log), () =>
            {
                _installed = null;
                ShowUninstalled(plan);
            }, StartUninstall);
        }

        private Log _log;

        private void Run(Action work, Action done, Action retry)
        {
            _busy = true;
            _log = NewLog();
            _log.Info($"Sprint Desk Setup {Payload.Version} ({Program.ExePath})");
            Task.Run(() =>
            {
                try
                {
                    work();
                    BeginInvoke((Action)(() => { _busy = false; done(); }));
                }
                catch (SetupException e)
                {
                    _log.Info("Failed: " + e.Message);
                    BeginInvoke((Action)(() => { _busy = false; ShowError(e.Message, retry); }));
                }
                catch (Exception e)
                {
                    _log.Info(e.ToString());
                    BeginInvoke((Action)(() => { _busy = false; ShowError(e.Message, retry); }));
                }
            });
        }

        // --- Pieces

        private void Reset()
        {
            _timer.Stop();
            _body.Controls.Clear();
            _details = null;
            _status = null;
            _primaryAction = _secondaryAction = _link1Action = _link2Action = null;
            AcceptButton = null;
            _secondary.Enabled = true;
            Links(null, null, null, null);
        }

        private void Fit(float bodyHeight)
        {
            int h = S(Header + 22) + S(Math.Max(bodyHeight + 18, 150)) + S(Footer);
            ClientSize = new Size(S(W), h);
            _body.Height = ClientSize.Height - S(Header + 22 + Footer);
            if (_details != null && _detailsOpen) _details.Height = Math.Max(S(60), _body.Height - _details.Top);
            LayoutFooter();
        }

        private void LayoutFooter()
        {
            int right = _footer.Width - S(Pad), top = S(16);
            var size = new Size(S(132), S(36));
            if (_hasPrimary)
            {
                _primary.Width = Math.Max(size.Width, TextRenderer.MeasureText(_primary.Text, _primary.Font).Width + S(_primary.Shield ? 56 : 36));
                _primary.Bounds = new Rectangle(right - _primary.Width, top, _primary.Width, size.Height);
                right -= _primary.Width + S(10);
            }
            _secondary.Width = Math.Max(S(96), TextRenderer.MeasureText(_secondary.Text, _secondary.Font).Width + S(36));
            _secondary.Bounds = new Rectangle(right - _secondary.Width, top, _secondary.Width, size.Height);
            _link1.Location = new Point(S(Pad), top + S(9));
            _link2.Location = new Point(_link1.Right + S(18), top + S(9));
        }

        private void Buttons(string primary, Action primaryAction, string secondary, Action secondaryAction, bool shield)
        {
            _hasPrimary = primary != null;
            _primary.Visible = _hasPrimary;
            _primary.Text = primary ?? "";
            _primary.Shield = shield && !Elevation.IsAdmin;
            _primaryAction = primaryAction;
            _secondary.Text = secondary;
            _secondaryAction = secondaryAction;
            _primary.Invalidate();
            _secondary.Invalidate();
        }

        private void Links(string one, Action oneAction, string two, Action twoAction)
        {
            _link1.Text = one ?? "";
            _link1.Visible = one != null;
            _link1Action = oneAction;
            _link2.Text = two ?? "";
            _link2.Visible = two != null;
            _link2Action = twoAction;
            _link1.Location = new Point(S(Pad), S(25));
            _link2.Location = new Point(_link1.Right + S(18), S(25));
        }

        private LinkLabel MakeLink() => new LinkLabel
        {
            AutoSize = true,
            LinkColor = LinkInk,
            ActiveLinkColor = AccentDark,
            VisitedLinkColor = LinkInk,
            LinkBehavior = LinkBehavior.HoverUnderline,
            BackColor = Bg,
        };

        private int Heading(string text, int y)
        {
            var l = new Label { Text = text, Font = new Font("Segoe UI Semibold", 13f), AutoSize = false, Location = new Point(0, y), ForeColor = Ink };
            l.Size = TextRenderer.MeasureText(text, l.Font, new Size(_body.Width, 0), TextFormatFlags.WordBreak);
            l.Width = _body.Width;
            _body.Controls.Add(l);
            return l.Bottom;
        }

        private int Para(string text, int y, Color color, float size = 9.75f, int indent = 0)
        {
            var font = new Font("Segoe UI", size);
            int width = _body.Width - indent;
            var l = new Label { Text = text, Font = font, AutoSize = false, Location = new Point(indent, y), ForeColor = color, UseMnemonic = false };
            l.Size = new Size(width, TextRenderer.MeasureText(text, font, new Size(width, 0), TextFormatFlags.WordBreak).Height);
            _body.Controls.Add(l);
            return l.Bottom;
        }

        private void Warn(string text)
        {
            var old = _body.Controls["warning"];
            if (old != null) _body.Controls.Remove(old);
            var l = new Label { Name = "warning", Text = text, AutoSize = false, ForeColor = Danger, BackColor = Bg, UseMnemonic = false };
            int bottom = _body.Controls.Cast<Control>().Select(c => c.Bottom).DefaultIfEmpty(0).Max();
            l.Bounds = new Rectangle(0, bottom + S(10), _body.Width, S(22));
            _body.Controls.Add(l);
            Fit(l.Bottom / _k + 4);
        }

        private void AddDetails(int y, bool visible)
        {
            _detailsOpen = visible;
            _details = new TextBox
            {
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                Font = new Font("Consolas", 8.5f),
                BackColor = Card,
                ForeColor = Ink,
                BorderStyle = BorderStyle.FixedSingle,
                Bounds = new Rectangle(0, y, _body.Width, Math.Max(S(120), _body.Height - y)),
                Visible = visible,
                Text = _logText.ToString(),
                TabStop = false,
            };
            _body.Controls.Add(_details);
            _details.SelectionStart = _details.TextLength;

        }

        private void ToggleDetails()
        {
            if (_details == null) return;
            _detailsOpen = !_detailsOpen;
            _details.Visible = _detailsOpen;
            _link1.Text = _detailsOpen ? "Hide details" : "Show details";
            if (_detailsOpen)
            {
                Fit((_details.Top + S(180)) / _k);
                _details.SelectionStart = _details.TextLength;
                _details.ScrollToCaret();
            }
            else
            {
                Fit(_details.Top / _k - 18);
            }
        }

        private void CountDown()
        {
            if (_closeIn <= 0)
            {
                _timer.Stop();
                Close();
                return;
            }
            _secondary.Text = $"Close ({_closeIn--})";
            LayoutFooter();
            _secondary.Invalidate();
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            StopCountDown();
        }

        private void StopCountDown()
        {
            if (!_timer.Enabled) return;
            _timer.Stop();
            _secondary.Text = "Close";
            LayoutFooter();
        }

        private static bool NeedsAdmin(Mode m) => Modes.ScopeOf(m) == Scope.Machine;

        private static void Open(string target)
        {
            try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true })?.Dispose(); } catch { }
        }

        private int S(float px) => (int)Math.Round(px * _k);

        private static Stream Resource(string name) => Assembly.GetExecutingAssembly().GetManifestResourceStream(name);

        /// <summary>A source checkout started at sign-in by `npm run setup` (a "Sprint Desk.vbs" in the Startup folder).</summary>
        private static string DetectCheckout()
        {
            try
            {
                string vbs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Sprint Desk.vbs");
                if (!File.Exists(vbs)) return null;
                var m = System.Text.RegularExpressions.Regex.Match(File.ReadAllText(vbs), @"([A-Za-z]:\\[^""]*?)\\server\.js");
                return m.Success && File.Exists(Path.Combine(m.Groups[1].Value, "config.json")) ? m.Groups[1].Value : null;
            }
            catch
            {
                return null;
            }
        }

        // --- /render: every screen as a PNG, for checking the layout without clicking through

        public static int Render(string dir)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Directory.CreateDirectory(dir);
            var none = new Args(new string[0]);
            var old = new Installed { Root = @"C:\Program Files\Sprint Desk", Mode = Mode.Iis, Scope = Scope.Machine, Port = 5179, Url = "http://sprint.localhost", DataDir = @"C:\ProgramData\Sprint Desk", Version = "0.9.0" };
            var same = new Installed { Root = old.Root, Mode = Mode.SignIn, Scope = Scope.User, Port = 5179, Url = "http://localhost:5179", DataDir = @"C:\Users\you\AppData\Local\Sprint Desk", Version = Payload.Version };
            var shots = new List<(string, Func<SetupForm>)>
            {
                ("1-install", () => new SetupForm(none, null, true, null)),
                ("2-install-more", () => { var f = new SetupForm(none, null, false, @"C:\Source\SprintDesk"); f._more = true; f.ShowChoose(); return f; }),
                ("3-update", () => new SetupForm(none, old, true, null)),
                ("4-reinstall", () => new SetupForm(none, same, true, null)),
                ("5-advanced", () => { var f = new SetupForm(none, old, true, null); f.ShowChoose(); return f; }),
                ("6-progress", () =>
                {
                    var f = new SetupForm(none, old, true, null);
                    f.ShowProgress($"Updating to {Payload.Version}");
                    f._status.Text = "Getting Node.js 24.24.0";
                    return f;
                }),
                ("7-done", () =>
                {
                    var f = new SetupForm(none, old, true, null);
                    var p = Plan.For(Mode.Iis, old);
                    f.ShowDone(p);
                    f._timer.Stop();
                    return f;
                }),
                ("8-done-new", () =>
                {
                    var f = new SetupForm(none, null, true, null);
                    Installer.Notes.Add(@"Brought settings and data over from C:\Source\SprintDesk.");
                    f.ShowDone(Plan.For(Mode.SignIn, null));
                    Installer.Notes.Clear();
                    return f;
                }),
                ("9-error", () =>
                {
                    var f = new SetupForm(none, old, true, null);
                    f._logText.AppendLine("> Stopping Sprint Desk").AppendLine("> Installing Sprint Desk 1.0.0").AppendLine("Failed: Code.exe has Sprint Desk's files open.");
                    f.ShowError("Code.exe has Sprint Desk's files open. Close it and try again.", () => { });
                    return f;
                }),
                ("10-uninstall", () => { var f = new SetupForm(none, old, true, null); f.ShowUninstall(); return f; }),
                ("11-port", () => { var f = new SetupForm(none, null, true, null); f.Warn("Port 5179 is in use. Choose another under More options."); return f; }),
            };
            foreach (var (name, make) in shots)
            {
                using (var form = make())
                {
                    form.StartPosition = FormStartPosition.Manual;
                    form.Location = new Point(-10000, -10000);
                    form.ShowInTaskbar = false;
                    form.Show();
                    Application.DoEvents();
                    using (var bmp = new Bitmap(form.Width, form.Height))
                    {
                        form.DrawToBitmap(bmp, new Rectangle(0, 0, form.Width, form.Height));
                        bmp.Save(Path.Combine(dir, name + ".png"), ImageFormat.Png);
                    }
                    form._busy = false;
                    form.Close();
                }
            }
            return 0;
        }

        // --- Controls

        /// <summary>A way to run it: a card with a radio dot, a heading and a line under it.</summary>
        private sealed class ModeCard : Control
        {
            private readonly float _k;
            public Mode Mode;
            public string Heading, Detail;
            public bool Selected, Usable = true, Recommended;
            private bool _hover;

            public ModeCard(float k)
            {
                _k = k;
                SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw | ControlStyles.Selectable | ControlStyles.SupportsTransparentBackColor, true);
                BackColor = Bg;
                TabStop = true;
            }

            protected override void OnCreateControl()
            {
                base.OnCreateControl();
                Cursor = Usable ? Cursors.Hand : Cursors.Default;
            }

            protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
            protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
            protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
            protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

            protected override void OnKeyDown(KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Space || e.KeyCode == Keys.Enter) OnClick(EventArgs.Empty);
                base.OnKeyDown(e);
            }

            private int S(float px) => (int)Math.Round(px * _k);

            protected override void OnPaint(PaintEventArgs e)
            {
                var g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                var r = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
                using (var path = Rounded(r, S(8)))
                using (var fill = new SolidBrush(Selected ? AccentSoft : Card))
                using (var pen = new Pen(Selected ? Accent : _hover && Usable ? ColorTranslator.FromHtml("#d6cabb") : Line, Selected || Focused ? 1.6f * _k : 1f))
                {
                    g.FillPath(fill, path);
                    g.DrawPath(pen, path);
                }
                int cy = Height / 2;
                var ring = new RectangleF(S(16), cy - S(8), S(16), S(16));
                using (var pen = new Pen(Selected ? Accent : Usable ? ColorTranslator.FromHtml("#b9ab9c") : Line, 1.4f * _k)) g.DrawEllipse(pen, ring);
                if (Selected) using (var dot = new SolidBrush(Accent)) g.FillEllipse(dot, ring.X + S(4), ring.Y + S(4), S(8), S(8));
                using (var bold = new Font("Segoe UI Semibold", 10f))
                using (var small = new Font("Segoe UI", 9f))
                {
                    var color = Usable ? Ink : Muted;
                    TextRenderer.DrawText(g, Heading, bold, new Point(S(44), S(8)), color, TextFormatFlags.NoPadding);
                    if (Recommended)
                    {
                        int x = S(44) + TextRenderer.MeasureText(g, Heading, bold, Size.Empty, TextFormatFlags.NoPadding).Width + S(8);
                        var size = TextRenderer.MeasureText(g, "Recommended", small, Size.Empty, TextFormatFlags.NoPadding);
                        var pill = new RectangleF(x, S(9), size.Width + S(12), size.Height + S(2));
                        using (var path = Rounded(pill, pill.Height / 2))
                        using (var b = new SolidBrush(Selected ? Color.White : AccentSoft))
                            g.FillPath(b, path);
                        TextRenderer.DrawText(g, "Recommended", small, new Point(x + S(6), S(10)), LinkInk, TextFormatFlags.NoPadding);
                    }
                    TextRenderer.DrawText(g, Detail, small, new Point(S(44), S(30)), Muted, TextFormatFlags.NoPadding);
                }
            }
        }

        /// <summary>A rounded button: orange with white text, or white with a line around it.</summary>
        private sealed class RoundButton : Button
        {
            private readonly bool _primary;
            private readonly float _k;
            private bool _hover, _down;
            public bool Shield;

            public RoundButton(bool primary, float k)
            {
                _primary = primary;
                _k = k;
                SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.SupportsTransparentBackColor, true);
                FlatStyle = FlatStyle.Flat;
                FlatAppearance.BorderSize = 0;
                BackColor = Bg;
                Font = new Font("Segoe UI Semibold", 9.75f);
                Cursor = Cursors.Hand;
            }

            protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
            protected override void OnMouseLeave(EventArgs e) { _hover = false; _down = false; Invalidate(); base.OnMouseLeave(e); }
            protected override void OnMouseDown(MouseEventArgs e) { _down = true; Invalidate(); base.OnMouseDown(e); }
            protected override void OnMouseUp(MouseEventArgs e) { _down = false; Invalidate(); base.OnMouseUp(e); }

            protected override void OnPaint(PaintEventArgs e)
            {
                var g = e.Graphics;
                g.Clear(Parent?.BackColor ?? Bg);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                var r = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
                Color fill = _primary ? (_down ? ColorTranslator.FromHtml("#d24f15") : _hover ? AccentDark : Accent) : (_down ? ColorTranslator.FromHtml("#efe6dc") : _hover ? ColorTranslator.FromHtml("#f7f1ea") : Card);
                if (!Enabled) fill = _primary ? ColorTranslator.FromHtml("#ffc2a6") : Card;
                using (var path = Rounded(r, 7 * _k))
                using (var b = new SolidBrush(fill))
                {
                    g.FillPath(b, path);
                    if (!_primary) using (var pen = new Pen(Line, 1f)) g.DrawPath(pen, path);
                    if (Focused && ShowFocusCues) using (var pen = new Pen(_primary ? ColorTranslator.FromHtml("#b8440f") : Accent, 1.4f * _k)) g.DrawPath(pen, path);
                }
                var color = _primary ? Color.White : Enabled ? Ink : Muted;
                var size = TextRenderer.MeasureText(g, Text, Font, Size.Empty, TextFormatFlags.NoPadding);
                int icon = Shield ? (int)(16 * _k) : 0, gap = Shield ? (int)(8 * _k) : 0;
                int x = (Width - size.Width - icon - gap) / 2;
                if (Shield)
                {
                    using (var shield = new Icon(SystemIcons.Shield, icon, icon)) g.DrawIcon(shield, new Rectangle(x, (Height - icon) / 2, icon, icon));
                }
                TextRenderer.DrawText(g, Text, Font, new Point(x + icon + gap, (Height - size.Height) / 2), color, TextFormatFlags.NoPadding);
            }
        }

        private static GraphicsPath Rounded(RectangleF r, float radius)
        {
            float d = radius * 2;
            var p = new GraphicsPath();
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }
    }
}
