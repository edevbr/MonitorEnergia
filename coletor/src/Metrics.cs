using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;

namespace MonitorEnergia
{
    public sealed class SampleMetrics
    {
        public PowerSample Power;
        public bool MemoryValid;
        public double MemoryUsedGb;
        public double MemoryTotalGb;
        public double MemoryPct;
        public double MemoryFreeGb;
        public bool NetValid;
        public double NetDownBytes;
        public double NetUpBytes;
        public double NetDownMbps;
        public double NetUpMbps;
        public string Interfaces;
        public bool DiskCounterValid;
        public double DiskReadBytes;
        public double DiskWriteBytes;
        public double DiskReadMbps;
        public double DiskWriteMbps;
        public bool DiskSpaceValid;
        public double DiskFreeGb;
        public double DiskTotalGb;
    }

    public sealed class SessionStateMonitor
    {
        private readonly string _path;

        public SessionStateMonitor(string path)
        {
            _path = path;
        }

        public string Read(int idleMinutes)
        {
            try
            {
                if (!File.Exists(_path)) return "unknown";
                DateTimeOffset write;
                var info = new FileInfo(_path);
                write = info.LastWriteTimeUtc;
                var ageCheck = DateTimeOffset.UtcNow - write;
                if (ageCheck.TotalSeconds > 15) return "unknown";
                string text = File.ReadAllText(_path, Encoding.UTF8);
                string updated;
                if (!JsonUtil.TryGetString(text, "updated_at", out updated)) return "unknown";
                DateTimeOffset dt;
                if (!DateTimeOffset.TryParse(updated, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out dt)) return "unknown";
                double age = (DateTimeOffset.Now - dt).TotalSeconds;
                if (age < 0) age = 0;
                if (age > 15) return "unknown";
                bool locked;
                bool displayOn;
                double idleSeconds;
                if (!JsonUtil.TryGetBool(text, "locked", out locked)) return "unknown";
                if (!JsonUtil.TryGetBool(text, "display_on", out displayOn)) return "unknown";
                if (!JsonUtil.TryGetNumber(text, "idle_seconds", out idleSeconds)) return "unknown";
                if (locked || !displayOn || idleSeconds >= idleMinutes * 60.0) return "idle";
                return "active";
            }
            catch
            {
                return "unknown";
            }
        }
    }

    public sealed class SystemMetricsCollector : IDisposable
    {
        private const int AdapterRefreshSeconds = 30;
        private readonly PdhQuery _disk = new PdhQuery(@"\PhysicalDisk(_Total)\Disk Read Bytes/sec", @"\PhysicalDisk(_Total)\Disk Write Bytes/sec");
        private readonly List<NetworkInterface> _adapters = new List<NetworkInterface>();
        private readonly Stopwatch _adaptersAge = new Stopwatch();
        private string _adapterNames;
        private readonly Dictionary<string, NetworkCounters> _netPrev = new Dictionary<string, NetworkCounters>();

        private sealed class NetworkCounters
        {
            public long Rx;
            public long Tx;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
        private struct MEMORYSTATUSEX
        {
            public uint dwLength;
            public uint dwMemoryLoad;
            public ulong ullTotalPhys;
            public ulong ullAvailPhys;
            public ulong ullTotalPageFile;
            public ulong ullAvailPageFile;
            public ulong ullTotalVirtual;
            public ulong ullAvailVirtual;
            public ulong ullAvailExtendedVirtual;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

        public SampleMetrics Read(double elapsedSeconds)
        {
            if (elapsedSeconds <= 0.01) elapsedSeconds = 1.0;
            var m = new SampleMetrics();
            ReadMemory(m);
            ReadNetwork(m, elapsedSeconds);
            ReadDisk(m, elapsedSeconds);
            return m;
        }

        private static void ReadMemory(SampleMetrics m)
        {
            try
            {
                var st = new MEMORYSTATUSEX();
                st.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
                if (!GlobalMemoryStatusEx(ref st)) return;
                double total = st.ullTotalPhys / 1073741824.0;
                double free = st.ullAvailPhys / 1073741824.0;
                if (total <= 0) return;
                m.MemoryTotalGb = total;
                m.MemoryFreeGb = free;
                m.MemoryUsedGb = Math.Max(0, total - free);
                m.MemoryPct = m.MemoryUsedGb / total * 100.0;
                m.MemoryValid = true;
            }
            catch { }
        }

        // Só placas de verdade: as virtuais do Hyper-V, WSL e VPN repetem o tráfego da placa física.
        private static bool IsPhysicalAdapter(NetworkInterface ni)
        {
            if (ni.OperationalStatus != OperationalStatus.Up) return false;
            if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback || ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) return false;
            string d = ni.Description;
            foreach (string word in new[] { "Virtual", "Hyper-V", "VMware", "VirtualBox", "TAP-", "WireGuard", "Wintun" })
                if (d.IndexOf(word, StringComparison.OrdinalIgnoreCase) >= 0) return false;
            return true;
        }

        private void RefreshAdapters()
        {
            if (_adaptersAge.IsRunning && _adaptersAge.Elapsed.TotalSeconds < AdapterRefreshSeconds) return;
            _adaptersAge.Restart();
            _adapters.Clear();
            var names = new List<string>();
            foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (!IsPhysicalAdapter(ni)) continue;
                _adapters.Add(ni);
                names.Add(ni.Name);
            }
            _adapterNames = names.Count > 0 ? string.Join(", ", names.ToArray()) : null;
        }

        private void ReadNetwork(SampleMetrics m, double elapsedSeconds)
        {
            try
            {
                RefreshAdapters();
                double rxBytes = 0, txBytes = 0;
                foreach (var ni in _adapters)
                {
                    IPv4InterfaceStatistics stats;
                    try { stats = ni.GetIPv4Statistics(); }
                    catch { continue; }
                    long rx = stats.BytesReceived, tx = stats.BytesSent;
                    NetworkCounters prev;
                    if (_netPrev.TryGetValue(ni.Id, out prev))
                    {
                        rxBytes += rx >= prev.Rx ? rx - prev.Rx : rx;
                        txBytes += tx >= prev.Tx ? tx - prev.Tx : tx;
                    }
                    _netPrev[ni.Id] = new NetworkCounters { Rx = rx, Tx = tx };
                }
                m.NetValid = true;
                m.NetDownBytes = rxBytes;
                m.NetUpBytes = txBytes;
                m.NetDownMbps = rxBytes / 1000000.0 / elapsedSeconds;
                m.NetUpMbps = txBytes / 1000000.0 / elapsedSeconds;
                m.Interfaces = _adapterNames;
            }
            catch { }
        }

        private void ReadDisk(SampleMetrics m, double elapsedSeconds)
        {
            try
            {
                var drive = new DriveInfo(Path.GetPathRoot(Environment.SystemDirectory));
                m.DiskTotalGb = drive.TotalSize / 1073741824.0;
                m.DiskFreeGb = drive.AvailableFreeSpace / 1073741824.0;
                m.DiskSpaceValid = true;
            }
            catch { }
            if (!_disk.Collect()) return;
            double read = 0, write = 0;
            m.DiskCounterValid = _disk.Read(0, delegate(string name, double value) { read = value; })
                && _disk.Read(1, delegate(string name, double value) { write = value; });
            m.DiskReadMbps = read / 1000000.0;
            m.DiskWriteMbps = write / 1000000.0;
            m.DiskReadBytes = read * elapsedSeconds;
            m.DiskWriteBytes = write * elapsedSeconds;
        }

        public void Dispose()
        {
            _disk.Dispose();
        }
    }
}
