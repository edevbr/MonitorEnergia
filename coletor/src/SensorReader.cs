using System;
using System.Collections.Generic;
using System.Globalization;
using System.ServiceProcess;
using System.Text;
using LibreHardwareMonitor.Hardware;

namespace MonitorEnergia
{
    public struct PowerSample
    {
        public double CpuWatts;
        public bool CpuValid;
        public double GpuWatts;
        public bool GpuValid;
        public double GpuUtilPct;
        public bool GpuUtilValid;
        public double GpuVramGb;
        public bool GpuVramValid;
        public double GpuVramTotalGb;
        public bool GpuVramTotalValid;
        public double GpuTempC;
        public bool GpuTempValid;
        public double GpuFanPct;
        public bool GpuFanValid;
    }

    public sealed class SensorReader : IDisposable
    {
        private readonly IList<PcProfile> _profiles;
        private Computer _computer;
        private IHardware _cpu, _gpu;
        private ISensor _cpuW, _gpuW, _gpuLoad, _vramUsed, _vramTotal, _gpuTemp, _gpuFan;

        public PcProfile Profile;
        public readonly Dictionary<string, string> Hardware = new Dictionary<string, string>();

        public SensorReader(IList<PcProfile> profiles)
        {
            _profiles = profiles;
        }

        public string Summary
        {
            get
            {
                return "perfil " + Profile.Id + ", CPU=" + NameOf(_cpuW) + ", GPU=" + NameOf(_gpuW) + ", uso=" + NameOf(_gpuLoad) + ", temperatura=" + NameOf(_gpuTemp);
            }
        }

        private static string NameOf(ISensor sensor)
        {
            return sensor == null ? "sem sensor" : sensor.Name;
        }

        private static void EnsurePawnIo()
        {
            try
            {
                using (var sc = new ServiceController("PawnIO"))
                {
                    if (sc.Status == ServiceControllerStatus.Stopped)
                    {
                        sc.Start();
                        sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(5));
                    }
                }
            }
            catch { /* Sem o driver, a leitura da CPU fica vazia e o resto continua. */ }
        }

        public void Open()
        {
            EnsurePawnIo();
            _computer = new Computer { IsCpuEnabled = true, IsGpuEnabled = true };
            _computer.Open();

            var gpus = new List<IHardware>();
            foreach (var hw in _computer.Hardware)
            {
                if (hw.HardwareType == HardwareType.Cpu && _cpu == null) _cpu = hw;
                else if (hw.HardwareType == HardwareType.GpuNvidia || hw.HardwareType == HardwareType.GpuAmd || hw.HardwareType == HardwareType.GpuIntel) gpus.Add(hw);
            }
            var names = new List<string>();
            foreach (var g in gpus) names.Add(g.Name);
            Hardware["cpu"] = _cpu == null ? null : _cpu.Name;
            Hardware["gpu"] = string.Join(" + ", names.ToArray());
            PcProfile.ReadBoard(Hardware);
            Profile = PcProfile.Choose(_profiles, Hardware);

            _gpu = PickGpu(gpus, Profile.Gpu);
            if (_cpu != null)
            {
                _cpu.Update();
                _cpuW = Find(_cpu, SensorType.Power, "cpu_w", true);
            }
            if (_gpu != null)
            {
                _gpu.Update();
                _gpuW = Find(_gpu, SensorType.Power, "gpu_w", true);
                _gpuLoad = Find(_gpu, SensorType.Load, "gpu_uso", false);
                _vramUsed = Find(_gpu, SensorType.SmallData, "gpu_memoria_usada", false);
                _vramTotal = Find(_gpu, SensorType.SmallData, "gpu_memoria_total", false);
                _gpuTemp = Find(_gpu, SensorType.Temperature, "gpu_temperatura", true);
                _gpuFan = Find(_gpu, SensorType.Control, "gpu_ventoinha", true);
            }
        }

        // Placa dedicada antes da integrada: o consumo da integrada já vem no pacote do processador.
        private static IHardware PickGpu(List<IHardware> gpus, string wanted)
        {
            if (!string.IsNullOrEmpty(wanted))
                foreach (var g in gpus) if (g.Name.IndexOf(wanted, StringComparison.OrdinalIgnoreCase) >= 0) return g;
            foreach (var g in gpus) if (g.HardwareType == HardwareType.GpuNvidia) return g;
            IHardware best = null;
            foreach (var g in gpus)
            {
                if (best == null) best = g;
                else if (g.Name.IndexOf(" RX ", StringComparison.OrdinalIgnoreCase) >= 0 || g.Name.IndexOf("Arc", StringComparison.OrdinalIgnoreCase) >= 0) best = g;
            }
            return best;
        }

        private ISensor Find(IHardware hw, SensorType type, string key, bool anyOfType)
        {
            List<string> wanted;
            if (Profile.Sensors.TryGetValue(key, out wanted))
                foreach (string name in wanted)
                    foreach (var s in hw.Sensors)
                        if (s.SensorType == type && s.Name.IndexOf(name, StringComparison.OrdinalIgnoreCase) >= 0) return s;
            if (anyOfType)
                foreach (var s in hw.Sensors) if (s.SensorType == type) return s;
            return null;
        }

        private static bool TryRead(ISensor sensor, out double value)
        {
            value = 0;
            if (sensor == null || !sensor.Value.HasValue) return false;
            value = sensor.Value.Value;
            return !double.IsNaN(value) && !double.IsInfinity(value);
        }

        public PowerSample Read()
        {
            var s = new PowerSample();
            if (_cpu != null) _cpu.Update();
            if (_gpu != null) _gpu.Update();
            double v;
            if (TryRead(_cpuW, out v) && v > 0) { s.CpuWatts = v; s.CpuValid = true; }
            if (TryRead(_gpuW, out v) && v > 0) { s.GpuWatts = v; s.GpuValid = true; }
            if (TryRead(_gpuLoad, out v) && v >= 0 && v <= 100) { s.GpuUtilPct = v; s.GpuUtilValid = true; }
            if (TryRead(_vramUsed, out v) && v >= 0) { s.GpuVramGb = v / 1024.0; s.GpuVramValid = true; }
            if (TryRead(_vramTotal, out v) && v > 0) { s.GpuVramTotalGb = v / 1024.0; s.GpuVramTotalValid = true; }
            if (TryRead(_gpuTemp, out v) && v > 0) { s.GpuTempC = v; s.GpuTempValid = true; }
            if (TryRead(_gpuFan, out v) && v >= 0 && v <= 100) { s.GpuFanPct = v; s.GpuFanValid = true; }
            return s;
        }

        // Sensores escolhidos nesta máquina, no formato do perfil.
        public Dictionary<string, string> Used()
        {
            var used = new Dictionary<string, string>();
            Action<string, ISensor> add = delegate(string key, ISensor s) { if (s != null) used[key] = s.Name; };
            add("cpu_w", _cpuW);
            add("gpu_w", _gpuW);
            add("gpu_uso", _gpuLoad);
            add("gpu_memoria_usada", _vramUsed);
            add("gpu_memoria_total", _vramTotal);
            add("gpu_temperatura", _gpuTemp);
            add("gpu_ventoinha", _gpuFan);
            return used;
        }

        // Tudo o que esta máquina expõe, para quem vai escrever um perfil.
        public string DescribeSensors()
        {
            var sb = new StringBuilder();
            foreach (var hw in _computer.Hardware)
            {
                hw.Update();
                sb.AppendLine().AppendLine(hw.HardwareType + ": " + hw.Name);
                foreach (var s in hw.Sensors)
                {
                    if (s.SensorType != SensorType.Power && s.SensorType != SensorType.Load && s.SensorType != SensorType.SmallData
                        && s.SensorType != SensorType.Temperature && s.SensorType != SensorType.Control) continue;
                    sb.AppendLine("  " + s.SensorType.ToString().PadRight(12) + s.Name.PadRight(34)
                        + (s.Value.HasValue ? s.Value.Value.ToString("0.##", CultureInfo.InvariantCulture) : "sem valor"));
                }
            }
            return sb.ToString();
        }

        public void Dispose()
        {
            try { if (_computer != null) _computer.Close(); }
            catch { }
            _computer = null;
            _cpu = _gpu = null;
            _cpuW = _gpuW = _gpuLoad = _vramUsed = _vramTotal = _gpuTemp = _gpuFan = null;
        }
    }
}
