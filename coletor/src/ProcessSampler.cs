using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace MonitorEnergia
{
    // Contadores do Windows lidos em bloco. Uma consulta com curinga custa bem menos que um PerformanceCounter por instância.
    public sealed class PdhQuery : IDisposable
    {
        private const uint FormatDouble = 0x00000200;
        private const uint MoreData = 0x800007D2;
        private static readonly int ItemSize = Marshal.SizeOf(typeof(Item));

        [StructLayout(LayoutKind.Sequential)]
        private struct Item
        {
            public IntPtr Name;
            public uint Status;
            public double Value;
        }

        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
        [DllImport("pdh.dll")]
        private static extern uint PdhCollectQueryData(IntPtr query);
        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr buffer);
        [DllImport("pdh.dll")]
        private static extern uint PdhCloseQuery(IntPtr query);

        private IntPtr _query;
        private IntPtr _buffer;
        private uint _capacity;
        private readonly List<IntPtr> _counters = new List<IntPtr>();

        public PdhQuery(params string[] paths)
        {
            if (PdhOpenQueryW(null, IntPtr.Zero, out _query) != 0) { _query = IntPtr.Zero; return; }
            foreach (string path in paths)
            {
                IntPtr counter;
                _counters.Add(PdhAddEnglishCounterW(_query, path, IntPtr.Zero, out counter) == 0 ? counter : IntPtr.Zero);
            }
            PdhCollectQueryData(_query);
        }

        public bool Collect()
        {
            return _query != IntPtr.Zero && PdhCollectQueryData(_query) == 0;
        }

        // Chama visit(instância, valor) para cada instância com leitura. Devolve false se o contador não existe.
        public bool Read(int index, Action<string, double> visit)
        {
            if (_query == IntPtr.Zero || _counters[index] == IntPtr.Zero) return false;
            uint size = _capacity, count;
            uint status = PdhGetFormattedCounterArrayW(_counters[index], FormatDouble, ref size, out count, _buffer);
            if (status == MoreData)
            {
                if (_buffer != IntPtr.Zero) Marshal.FreeHGlobal(_buffer);
                _capacity = size + size / 2;
                _buffer = Marshal.AllocHGlobal((int)_capacity);
                size = _capacity;
                status = PdhGetFormattedCounterArrayW(_counters[index], FormatDouble, ref size, out count, _buffer);
            }
            if (status != 0) return false;
            for (int i = 0; i < count; i++)
            {
                var item = (Item)Marshal.PtrToStructure(IntPtr.Add(_buffer, i * ItemSize), typeof(Item));
                if (item.Status <= 1 && !double.IsNaN(item.Value)) visit(Marshal.PtrToStringUni(item.Name), item.Value);
            }
            return true;
        }

        public void Dispose()
        {
            if (_query != IntPtr.Zero) PdhCloseQuery(_query);
            if (_buffer != IntPtr.Zero) Marshal.FreeHGlobal(_buffer);
            _query = _buffer = IntPtr.Zero;
        }
    }

    // Reparte a potência de CPU e GPU entre os programas, pelo uso nos últimos 10 minutos.
    public sealed class ProcessSampler : IDisposable
    {
        private const int WindowBuckets = 120;
        private const int SystemProcessInformation = 5;
        private const int LengthMismatch = unchecked((int)0xC0000004);

        [DllImport("ntdll.dll")]
        private static extern int NtQuerySystemInformation(int infoClass, IntPtr buffer, int length, out int needed);

        private sealed class Usage
        {
            public double Cpu;
            public double Gpu;
            public long Ram;
        }

        private struct Seen
        {
            public long Created;
            public long CpuTime;
        }

        private readonly Queue<Dictionary<string, Usage>> _window = new Queue<Dictionary<string, Usage>>();
        private readonly Dictionary<string, Usage> _totals = new Dictionary<string, Usage>();
        private readonly Dictionary<int, double> _gpuByPid = new Dictionary<int, double>();
        private readonly Dictionary<long, string> _names = new Dictionary<long, string>();
        private Dictionary<int, Seen> _previous = new Dictionary<int, Seen>();
        private Dictionary<string, Usage> _latestBucket = new Dictionary<string, Usage>();
        private readonly PdhQuery _gpu = new PdhQuery(@"\GPU Engine(*)\Utilization Percentage");
        private IntPtr _buffer;
        private int _capacity = 512 * 1024;
        private IList<ProcessEstimate> _latest = new List<ProcessEstimate>();

        public IList<ProcessEstimate> Latest
        {
            get { return _latest; }
        }

        private static int PidOf(string instance)
        {
            int i = instance.IndexOf("pid_", StringComparison.OrdinalIgnoreCase);
            if (i < 0) return 0;
            int pid = 0;
            for (i += 4; i < instance.Length && instance[i] >= '0' && instance[i] <= '9'; i++) pid = pid * 10 + (instance[i] - '0');
            return pid;
        }

        private bool Snapshot()
        {
            for (int attempt = 0; attempt < 5; attempt++)
            {
                if (_buffer == IntPtr.Zero) _buffer = Marshal.AllocHGlobal(_capacity);
                int needed;
                int status = NtQuerySystemInformation(SystemProcessInformation, _buffer, _capacity, out needed);
                if (status == 0) return true;
                if (status != LengthMismatch) return false;
                Marshal.FreeHGlobal(_buffer);
                _buffer = IntPtr.Zero;
                _capacity = Math.Max(needed, _capacity) + 256 * 1024;
            }
            return false;
        }

        public void Sample()
        {
            _gpuByPid.Clear();
            if (_gpu.Collect())
            {
                _gpu.Read(0, delegate(string instance, double value)
                {
                    if (value <= 0) return;
                    int pid = PidOf(instance);
                    double sum;
                    _gpuByPid.TryGetValue(pid, out sum);
                    _gpuByPid[pid] = sum + value;
                });
            }
            if (!Snapshot()) return;

            var bucket = new Dictionary<string, Usage>();
            var current = new Dictionary<int, Seen>();
            IntPtr p = _buffer;
            while (true)
            {
                // Campos de SYSTEM_PROCESS_INFORMATION em 64 bits.
                int next = Marshal.ReadInt32(p, 0);
                int pid = (int)Marshal.ReadInt64(p, 80);
                if (pid > 0)
                {
                    long created = Marshal.ReadInt64(p, 32);
                    long cpu = Marshal.ReadInt64(p, 40) + Marshal.ReadInt64(p, 48);
                    string name = NameOf(p, pid, created);
                    Usage u;
                    if (!bucket.TryGetValue(name, out u)) bucket[name] = u = new Usage();
                    Seen seen;
                    if (_previous.TryGetValue(pid, out seen) && seen.Created == created && cpu > seen.CpuTime) u.Cpu += (cpu - seen.CpuTime) / 1e7;
                    double gpu;
                    if (_gpuByPid.TryGetValue(pid, out gpu)) u.Gpu += gpu;
                    u.Ram += Marshal.ReadInt64(p, 144);
                    current[pid] = new Seen { Created = created, CpuTime = cpu };
                }
                if (next == 0) break;
                p = IntPtr.Add(p, next);
            }
            _previous = current;
            if (_names.Count > current.Count * 2 + 200) _names.Clear();

            foreach (var kv in bucket) Accumulate(kv.Key, kv.Value, 1);
            _window.Enqueue(bucket);
            if (_window.Count > WindowBuckets)
                foreach (var kv in _window.Dequeue()) Accumulate(kv.Key, kv.Value, -1);
            _latestBucket = bucket;
        }

        private string NameOf(IntPtr p, int pid, long created)
        {
            long key = created ^ ((long)pid << 40);
            string name;
            if (_names.TryGetValue(key, out name)) return name;
            int length = Marshal.ReadInt16(p, 56) / 2;
            IntPtr text = Marshal.ReadIntPtr(p, 64);
            name = length > 0 && text != IntPtr.Zero ? Marshal.PtrToStringUni(text, length) : "Sistema";
            if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 4);
            _names[key] = name;
            return name;
        }

        private void Accumulate(string name, Usage u, int sign)
        {
            Usage t;
            if (!_totals.TryGetValue(name, out t)) _totals[name] = t = new Usage();
            t.Cpu += sign * u.Cpu;
            t.Gpu += sign * u.Gpu;
            if (sign < 0 && t.Cpu < 1e-9 && t.Gpu < 1e-6 && !_latestBucket.ContainsKey(name)) _totals.Remove(name);
        }

        public IList<ProcessEstimate> UpdateTop(double cpuW, double gpuW, double memoryUsedGb)
        {
            var result = new List<ProcessEstimate>();
            double measured = Math.Max(0, cpuW) + Math.Max(0, gpuW);
            double totalCpu = 0, totalGpu = 0;
            foreach (var u in _totals.Values) { totalCpu += u.Cpu; totalGpu += u.Gpu; }
            if (measured > 0 && _totals.Count > 0)
            {
                var ranked = new List<ProcessEstimate>(_totals.Count);
                foreach (var kv in _totals)
                {
                    double watts = (totalCpu > 0 ? Math.Max(0, kv.Value.Cpu) / totalCpu * Math.Max(0, cpuW) : 0)
                        + (totalGpu > 0 ? Math.Max(0, kv.Value.Gpu) / totalGpu * Math.Max(0, gpuW) : 0);
                    Usage now;
                    double ram = _latestBucket.TryGetValue(kv.Key, out now) ? now.Ram / 1073741824.0 : 0;
                    ranked.Add(new ProcessEstimate { Name = kv.Key, Watts = watts, RamGb = ram, Share = watts / measured * 100 });
                }
                ranked.Sort(delegate(ProcessEstimate a, ProcessEstimate b) { return b.Watts.CompareTo(a.Watts); });
                double topW = 0, topRam = 0;
                for (int i = 0; i < ranked.Count && i < 5; i++)
                {
                    if (ranked[i].Watts < 0.05) break;
                    result.Add(ranked[i]);
                    topW += ranked[i].Watts;
                    topRam += ranked[i].RamGb;
                }
                double otherW = Math.Max(0, measured - topW);
                if (otherW > 0.05)
                    result.Add(new ProcessEstimate { Name = "Outros", Watts = otherW, RamGb = Math.Max(0, memoryUsedGb - topRam), Share = otherW / measured * 100 });
            }
            _latest = result;
            return result;
        }

        public void Dispose()
        {
            _gpu.Dispose();
            if (_buffer != IntPtr.Zero) Marshal.FreeHGlobal(_buffer);
            _buffer = IntPtr.Zero;
        }
    }
}
