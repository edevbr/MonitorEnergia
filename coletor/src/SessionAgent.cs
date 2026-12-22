using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace MonitorEnergia
{
    public static class SessionAgent
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct LASTINPUTINFO
        {
            public uint cbSize;
            public uint dwTime;
        }

        [DllImport("user32.dll")]
        private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool CloseDesktop(IntPtr hDesktop);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);

        private const uint DESKTOP_READOBJECTS = 0x0001;
        private const int UOI_NAME = 2;

        private sealed class PowerWindow : NativeWindow
        {
            private static readonly Guid GUID_CONSOLE_DISPLAY_STATE = new Guid("6fe69556-704a-47a0-8f24-c28d936fda47");
            public volatile bool DisplayOn = true;

            [DllImport("user32.dll", SetLastError = true)]
            private static extern IntPtr RegisterPowerSettingNotification(IntPtr hRecipient, ref Guid PowerSettingGuid, int Flags);

            public PowerWindow()
            {
                var cp = new CreateParams();
                cp.Caption = "MonitorEnergiaPower";
                cp.X = -32000;
                cp.Y = -32000;
                cp.Width = 1;
                cp.Height = 1;
                cp.Style = unchecked((int)0x80000000);
                CreateHandle(cp);
                try
                {
                    Guid guid = GUID_CONSOLE_DISPLAY_STATE;
                    RegisterPowerSettingNotification(Handle, ref guid, 0);
                }
                catch { }
            }

            protected override void WndProc(ref Message m)
            {
                const int WM_POWERBROADCAST = 0x218;
                const int PBT_POWERSETTINGCHANGE = 0x8013;
                if (m.Msg == WM_POWERBROADCAST && m.WParam.ToInt32() == PBT_POWERSETTINGCHANGE && m.LParam != IntPtr.Zero)
                {
                    try
                    {
                        int dataLength = Marshal.ReadInt32(m.LParam, 16);
                        if (dataLength >= 4)
                        {
                            int data = Marshal.ReadInt32(m.LParam, 20);
                            DisplayOn = data != 0;
                        }
                    }
                    catch { }
                }
                base.WndProc(ref m);
            }

            public void Close()
            {
                try { DestroyHandle(); } catch { }
            }
        }

        private static double GetIdleSeconds()
        {
            try
            {
                var lii = new LASTINPUTINFO();
                lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
                if (!GetLastInputInfo(ref lii)) return 0;
                uint now = unchecked((uint)Environment.TickCount);
                uint diff = now - lii.dwTime;
                return diff / 1000.0;
            }
            catch { return 0; }
        }

        private static bool IsLocked()
        {
            IntPtr h = IntPtr.Zero;
            try
            {
                h = OpenInputDesktop(0, false, DESKTOP_READOBJECTS);
                if (h == IntPtr.Zero) return true;
                var name = new StringBuilder(256);
                int needed;
                if (!GetUserObjectInformation(h, UOI_NAME, name, name.Capacity * 2, out needed)) return false;
                string desktop = name.ToString();
                return !string.Equals(desktop, "Default", StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
            finally
            {
                if (h != IntPtr.Zero) { try { CloseDesktop(h); } catch { } }
            }
        }

        public static int Run(AppPaths paths, CollectorConfig cfg, Logger logger)
        {
            bool created;
            using (var mutex = new Mutex(true, "Local\\MonitorEnergiaAgent", out created))
            {
                if (!created)
                {
                    logger.Info("Agente de sessao ja em execucao.");
                    return 0;
                }
                logger.Info("Agente de sessao iniciado para " + Environment.UserName + ".");
                var power = new PowerWindow();
                try
                {
                    var inv = CultureInfo.InvariantCulture;
                    while (true)
                    {
                        try { Application.DoEvents(); } catch { }
                        bool locked = IsLocked();
                        bool displayOn = power.DisplayOn;
                        double idle = GetIdleSeconds();
                        bool idleState = locked || !displayOn || idle >= cfg.IdleMinutes * 60.0;
                        string state = idleState ? "idle" : "active";
                        var sb = new StringBuilder(260);
                        sb.Append("{\"updated_at\":\"").Append(DateTimeOffset.Now.ToString("yyyy-MM-ddTHH:mm:sszzz", inv)).Append("\"");
                        sb.Append(",\"user\":\"").Append(JsonUtil.Escape(Environment.UserName)).Append("\"");
                        sb.Append(",\"locked\":").Append(locked ? "true" : "false");
                        sb.Append(",\"display_on\":").Append(displayOn ? "true" : "false");
                        sb.Append(",\"idle_seconds\":").Append(idle.ToString("0.#", inv));
                        sb.Append(",\"state\":\"").Append(state).Append("\"}");
                        AtomicFile.WriteAllText(paths.Session, sb.ToString());
                        Thread.Sleep(1000);
                    }
                }
                finally
                {
                    power.Close();
                }
            }
        }
    }
}
