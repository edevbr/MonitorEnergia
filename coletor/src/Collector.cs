using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace MonitorEnergia
{
    public sealed class ProcessEstimate
    {
        public string Name;
        public double Watts;
        public double Share;
        public double RamGb;

        public string ToJson()
        {
            var inv = CultureInfo.InvariantCulture;
            return "{\"name\":\"" + JsonUtil.Escape(Name) + "\",\"watts\":" + Watts.ToString("0.##", inv)
                + ",\"share\":" + Share.ToString("0.##", inv)
                + ",\"ram_gb\":" + RamGb.ToString("0.##", inv) + "}";
        }
    }

    public sealed class HourBucket
    {
        public DateTimeOffset HourStart;
        public int Samples;
        public int CpuSamples;
        public int GpuSamples;
        public int RamSamples;
        public int NetSamples;
        public int DiskSamples;
        public int GpuUtilSamples;
        public int GpuVramSamples;
        public int GpuTempSamples;
        public int GpuFanSamples;

        public double SumCpu;
        public double SumGpu;
        public double SumBase;
        public double SumTotal;
        public double MinTotal = double.MaxValue;
        public double MaxTotal = double.MinValue;

        public double SumRam;
        public double MaxRam;
        public double SumNetDownMbps;
        public double SumNetUpMbps;
        public double SumNetDownBytes;
        public double SumNetUpBytes;
        public double SumDiskReadMbps;
        public double SumDiskWriteMbps;
        public double SumDiskReadBytes;
        public double SumDiskWriteBytes;
        public double SumGpuUtil;
        public double SumGpuVram;
        public double SumGpuTemp;
        public double SumGpuFan;

        public int ActiveSeconds;
        public int IdleSeconds;
        public int UnknownSeconds;
        public double ActiveKwh;
        public double IdleKwh;
        public double UnknownKwh;
        public double DiskFreeGb;
        public double DiskTotalGb;

        public HourBucket() { }

        public HourBucket(DateTimeOffset hourStart)
        {
            Reset(hourStart);
        }

        public void Reset(DateTimeOffset hourStart)
        {
            HourStart = hourStart;
            Samples = 0;
            CpuSamples = 0;
            GpuSamples = 0;
            RamSamples = 0;
            NetSamples = 0;
            DiskSamples = 0;
            GpuUtilSamples = 0;
            GpuVramSamples = 0;
            GpuTempSamples = 0;
            GpuFanSamples = 0;
            SumCpu = 0;
            SumGpu = 0;
            SumBase = 0;
            SumTotal = 0;
            MinTotal = double.MaxValue;
            MaxTotal = double.MinValue;
            SumRam = 0;
            MaxRam = 0;
            SumNetDownMbps = 0;
            SumNetUpMbps = 0;
            SumNetDownBytes = 0;
            SumNetUpBytes = 0;
            SumDiskReadMbps = 0;
            SumDiskWriteMbps = 0;
            SumDiskReadBytes = 0;
            SumDiskWriteBytes = 0;
            SumGpuUtil = 0;
            SumGpuVram = 0;
            SumGpuTemp = 0;
            SumGpuFan = 0;
            ActiveSeconds = 0;
            IdleSeconds = 0;
            UnknownSeconds = 0;
            ActiveKwh = 0;
            IdleKwh = 0;
            UnknownKwh = 0;
        }

        public void Add(double cpuWatts, bool cpuValid, double gpuWatts, bool gpuValid, double baseWatts)
        {
            AddRich(cpuWatts, cpuValid, gpuWatts, gpuValid, baseWatts,
                null, null, null, null, null, null, null, null, null, null, null, null, null, "unknown");
        }

        public void AddRich(double cpuWatts, bool cpuValid, double gpuWatts, bool gpuValid, double baseWatts,
            double? ramGb,
            double? netDownBytes, double? netUpBytes, double? netDownMbps, double? netUpMbps,
            double? diskReadBytes, double? diskWriteBytes, double? diskReadMbps, double? diskWriteMbps,
            double? gpuUtilPct, double? gpuVramGb, double? gpuTempC, double? gpuFanPct,
            string sessionState)
        {
            double c = cpuValid ? cpuWatts : 0.0;
            double g = gpuValid ? gpuWatts : 0.0;
            double total = c + g + baseWatts;
            Samples++;
            if (cpuValid) { CpuSamples++; SumCpu += c; }
            if (gpuValid) { GpuSamples++; SumGpu += g; }
            SumBase += baseWatts;
            SumTotal += total;
            if (total < MinTotal) MinTotal = total;
            if (total > MaxTotal) MaxTotal = total;

            if (ramGb.HasValue && IsFinite(ramGb.Value))
            {
                RamSamples++;
                SumRam += ramGb.Value;
                if (ramGb.Value > MaxRam) MaxRam = ramGb.Value;
            }
            if (netDownBytes.HasValue || netUpBytes.HasValue)
            {
                NetSamples++;
                if (netDownBytes.HasValue && IsFinite(netDownBytes.Value) && netDownBytes.Value > 0) SumNetDownBytes += netDownBytes.Value;
                if (netUpBytes.HasValue && IsFinite(netUpBytes.Value) && netUpBytes.Value > 0) SumNetUpBytes += netUpBytes.Value;
                if (netDownMbps.HasValue && IsFinite(netDownMbps.Value) && netDownMbps.Value >= 0) SumNetDownMbps += netDownMbps.Value;
                if (netUpMbps.HasValue && IsFinite(netUpMbps.Value) && netUpMbps.Value >= 0) SumNetUpMbps += netUpMbps.Value;
            }
            if (diskReadBytes.HasValue || diskWriteBytes.HasValue)
            {
                DiskSamples++;
                if (diskReadBytes.HasValue && IsFinite(diskReadBytes.Value) && diskReadBytes.Value > 0) SumDiskReadBytes += diskReadBytes.Value;
                if (diskWriteBytes.HasValue && IsFinite(diskWriteBytes.Value) && diskWriteBytes.Value > 0) SumDiskWriteBytes += diskWriteBytes.Value;
                if (diskReadMbps.HasValue && IsFinite(diskReadMbps.Value) && diskReadMbps.Value >= 0) SumDiskReadMbps += diskReadMbps.Value;
                if (diskWriteMbps.HasValue && IsFinite(diskWriteMbps.Value) && diskWriteMbps.Value >= 0) SumDiskWriteMbps += diskWriteMbps.Value;
            }
            if (gpuUtilPct.HasValue && IsFinite(gpuUtilPct.Value) && gpuUtilPct.Value >= 0) { GpuUtilSamples++; SumGpuUtil += gpuUtilPct.Value; }
            if (gpuVramGb.HasValue && IsFinite(gpuVramGb.Value) && gpuVramGb.Value >= 0) { GpuVramSamples++; SumGpuVram += gpuVramGb.Value; }
            if (gpuTempC.HasValue && IsFinite(gpuTempC.Value) && gpuTempC.Value >= 0) { GpuTempSamples++; SumGpuTemp += gpuTempC.Value; }
            if (gpuFanPct.HasValue && IsFinite(gpuFanPct.Value) && gpuFanPct.Value >= 0) { GpuFanSamples++; SumGpuFan += gpuFanPct.Value; }

            double kwhSlice = total / 3600000.0;
            if (sessionState == "active")
            {
                ActiveSeconds++;
                ActiveKwh += kwhSlice;
            }
            else if (sessionState == "idle")
            {
                IdleSeconds++;
                IdleKwh += kwhSlice;
            }
            else
            {
                UnknownSeconds++;
                UnknownKwh += kwhSlice;
            }
        }

        private static bool IsFinite(double v)
        {
            return !double.IsNaN(v) && !double.IsInfinity(v);
        }

        public double AvgCpu { get { return CpuSamples > 0 ? SumCpu / CpuSamples : 0.0; } }
        public double AvgGpu { get { return GpuSamples > 0 ? SumGpu / GpuSamples : 0.0; } }
        public double AvgBase { get { return Samples > 0 ? SumBase / Samples : 0.0; } }
        public double AvgTotal { get { return Samples > 0 ? SumTotal / Samples : 0.0; } }
        public double EnergyKwh { get { return SumTotal / 3600000.0; } }
        public bool IsPartial { get { return Samples < 3600; } }

        public string StateName
        {
            get
            {
                if (Samples == 0) return null;
                if (UnknownSeconds >= ActiveSeconds && UnknownSeconds >= IdleSeconds && UnknownSeconds > 0) return "unknown";
                if (IdleSeconds > ActiveSeconds) return "idle";
                if (ActiveSeconds > 0) return "active";
                return "unknown";
            }
        }

        public string ToJsonLine()
        {
            return ToRecordJson(null);
        }

        public string ToRecordJson(IList<ProcessEstimate> processes)
        {
            var inv = CultureInfo.InvariantCulture;
            var sb = new StringBuilder(900);
            sb.Append("{\"v\":2");
            sb.Append(",\"hour_start\":\"").Append(FormatHour(HourStart)).Append("\"");
            sb.Append(",\"samples\":").Append(Samples.ToString(inv));
            sb.Append(",\"partial\":").Append(IsPartial ? "true" : "false");
            sb.Append(",\"cpu_w\":").Append(CpuSamples > 0 ? AvgCpu.ToString("0.##", inv) : "null");
            sb.Append(",\"gpu_w\":").Append(GpuSamples > 0 ? AvgGpu.ToString("0.##", inv) : "null");
            sb.Append(",\"base_w\":").Append(AvgBase.ToString("0.##", inv));
            sb.Append(",\"total_w\":").Append(AvgTotal.ToString("0.##", inv));
            sb.Append(",\"energy_kwh\":").Append(EnergyKwh.ToString("0.#####", inv));
            if (Samples > 0)
            {
                sb.Append(",\"min_w\":").Append(MinTotal.ToString("0.##", inv));
                sb.Append(",\"max_w\":").Append(MaxTotal.ToString("0.##", inv));
            }
            sb.Append(",\"ram_gb\":").Append(RamSamples > 0 ? (SumRam / RamSamples).ToString("0.###", inv) : "null");
            sb.Append(",\"ram_max_gb\":").Append(RamSamples > 0 ? MaxRam.ToString("0.###", inv) : "null");
            sb.Append(",\"net_down_gb\":").Append(NetSamples > 0 ? (SumNetDownBytes / 1e9).ToString("0.#####", inv) : "null");
            sb.Append(",\"net_up_gb\":").Append(NetSamples > 0 ? (SumNetUpBytes / 1e9).ToString("0.#####", inv) : "null");
            sb.Append(",\"net_down_mbps\":").Append(NetSamples > 0 ? (SumNetDownMbps / NetSamples).ToString("0.###", inv) : "null");
            sb.Append(",\"net_up_mbps\":").Append(NetSamples > 0 ? (SumNetUpMbps / NetSamples).ToString("0.###", inv) : "null");
            sb.Append(",\"disk_read_gb\":").Append(DiskSamples > 0 ? (SumDiskReadBytes / 1e9).ToString("0.#####", inv) : "null");
            sb.Append(",\"disk_write_gb\":").Append(DiskSamples > 0 ? (SumDiskWriteBytes / 1e9).ToString("0.#####", inv) : "null");
            sb.Append(",\"disk_read_mbps\":").Append(DiskSamples > 0 ? (SumDiskReadMbps / DiskSamples).ToString("0.###", inv) : "null");
            sb.Append(",\"disk_write_mbps\":").Append(DiskSamples > 0 ? (SumDiskWriteMbps / DiskSamples).ToString("0.###", inv) : "null");
            sb.Append(",\"gpu_util_pct\":").Append(GpuUtilSamples > 0 ? (SumGpuUtil / GpuUtilSamples).ToString("0.##", inv) : "null");
            sb.Append(",\"gpu_vram_gb\":").Append(GpuVramSamples > 0 ? (SumGpuVram / GpuVramSamples).ToString("0.###", inv) : "null");
            sb.Append(",\"gpu_temp_c\":").Append(GpuTempSamples > 0 ? (SumGpuTemp / GpuTempSamples).ToString("0.#", inv) : "null");
            sb.Append(",\"gpu_fan_pct\":").Append(GpuFanSamples > 0 ? (SumGpuFan / GpuFanSamples).ToString("0.#", inv) : "null");
            sb.Append(",\"active_seconds\":").Append(ActiveSeconds.ToString(inv));
            sb.Append(",\"idle_seconds\":").Append(IdleSeconds.ToString(inv));
            sb.Append(",\"unknown_seconds\":").Append(UnknownSeconds.ToString(inv));
            sb.Append(",\"active_kwh\":").Append(ActiveKwh.ToString("0.#####", inv));
            sb.Append(",\"idle_kwh\":").Append(IdleKwh.ToString("0.#####", inv));
            sb.Append(",\"unknown_kwh\":").Append(UnknownKwh.ToString("0.#####", inv));
            if (DiskTotalGb > 0)
                sb.Append(",\"disk_free_gb\":").Append(DiskFreeGb.ToString("0.#", inv)).Append(",\"disk_total_gb\":").Append(DiskTotalGb.ToString("0.#", inv));
            sb.Append(",\"state\":").Append(StateName == null ? "null" : "\"" + StateName + "\"");
            if (processes != null && processes.Count > 0)
            {
                sb.Append(",\"processes\":[");
                bool first = true;
                foreach (var p in processes)
                {
                    if (!first) sb.Append(',');
                    sb.Append(p.ToJson());
                    first = false;
                }
                sb.Append("]");
            }
            sb.Append(",\"saved_at\":\"").Append(DateTimeOffset.Now.ToString("yyyy-MM-ddTHH:mm:sszzz", inv)).Append("\"");
            sb.Append("}");
            return sb.ToString();
        }

        public static string FormatHour(DateTimeOffset value)
        {
            return value.ToString("yyyy-MM-ddTHH:mm:sszzz", CultureInfo.InvariantCulture);
        }

        public bool SaveState(string path)
        {
            if (Samples == 0) return false;
            var inv = CultureInfo.InvariantCulture;
            var sb = new StringBuilder(900);
            sb.AppendLine("v=2");
            sb.AppendLine("hour_start=" + FormatHour(HourStart));
            sb.AppendLine("samples=" + Samples.ToString(inv));
            sb.AppendLine("cpu_samples=" + CpuSamples.ToString(inv));
            sb.AppendLine("gpu_samples=" + GpuSamples.ToString(inv));
            sb.AppendLine("ram_samples=" + RamSamples.ToString(inv));
            sb.AppendLine("net_samples=" + NetSamples.ToString(inv));
            sb.AppendLine("disk_samples=" + DiskSamples.ToString(inv));
            sb.AppendLine("gpu_util_samples=" + GpuUtilSamples.ToString(inv));
            sb.AppendLine("gpu_vram_samples=" + GpuVramSamples.ToString(inv));
            sb.AppendLine("gpu_temp_samples=" + GpuTempSamples.ToString(inv));
            sb.AppendLine("gpu_fan_samples=" + GpuFanSamples.ToString(inv));
            sb.AppendLine("sum_cpu=" + SumCpu.ToString("R", inv));
            sb.AppendLine("sum_gpu=" + SumGpu.ToString("R", inv));
            sb.AppendLine("sum_base=" + SumBase.ToString("R", inv));
            sb.AppendLine("sum_total=" + SumTotal.ToString("R", inv));
            sb.AppendLine("min_total=" + MinTotal.ToString("R", inv));
            sb.AppendLine("max_total=" + MaxTotal.ToString("R", inv));
            sb.AppendLine("sum_ram=" + SumRam.ToString("R", inv));
            sb.AppendLine("max_ram=" + MaxRam.ToString("R", inv));
            sb.AppendLine("sum_net_down_mbps=" + SumNetDownMbps.ToString("R", inv));
            sb.AppendLine("sum_net_up_mbps=" + SumNetUpMbps.ToString("R", inv));
            sb.AppendLine("sum_net_down_bytes=" + SumNetDownBytes.ToString("R", inv));
            sb.AppendLine("sum_net_up_bytes=" + SumNetUpBytes.ToString("R", inv));
            sb.AppendLine("sum_disk_read_mbps=" + SumDiskReadMbps.ToString("R", inv));
            sb.AppendLine("sum_disk_write_mbps=" + SumDiskWriteMbps.ToString("R", inv));
            sb.AppendLine("sum_disk_read_bytes=" + SumDiskReadBytes.ToString("R", inv));
            sb.AppendLine("sum_disk_write_bytes=" + SumDiskWriteBytes.ToString("R", inv));
            sb.AppendLine("sum_gpu_util=" + SumGpuUtil.ToString("R", inv));
            sb.AppendLine("sum_gpu_vram=" + SumGpuVram.ToString("R", inv));
            sb.AppendLine("sum_gpu_temp=" + SumGpuTemp.ToString("R", inv));
            sb.AppendLine("sum_gpu_fan=" + SumGpuFan.ToString("R", inv));
            sb.AppendLine("active_seconds=" + ActiveSeconds.ToString(inv));
            sb.AppendLine("idle_seconds=" + IdleSeconds.ToString(inv));
            sb.AppendLine("unknown_seconds=" + UnknownSeconds.ToString(inv));
            sb.AppendLine("active_kwh=" + ActiveKwh.ToString("R", inv));
            sb.AppendLine("idle_kwh=" + IdleKwh.ToString("R", inv));
            sb.AppendLine("unknown_kwh=" + UnknownKwh.ToString("R", inv));
            AtomicFile.WriteAllText(path, sb.ToString());
            return true;
        }

        public static HourBucket TryLoadState(string path)
        {
            try
            {
                if (!File.Exists(path)) return null;
                string[] lines = File.ReadAllLines(path, Encoding.UTF8);
                var map = new Dictionary<string, string>();
                foreach (var line in lines)
                {
                    int eq = line.IndexOf('=');
                    if (eq > 0) map[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim();
                }
                string hs;
                if (!map.TryGetValue("hour_start", out hs)) return null;
                var bucket = new HourBucket();
                bucket.HourStart = DateTimeOffset.ParseExact(hs, "yyyy-MM-ddTHH:mm:sszzz", CultureInfo.InvariantCulture);
                int samples;
                if (!map.TryGetValue("samples", out hs) || !int.TryParse(hs, NumberStyles.Integer, CultureInfo.InvariantCulture, out samples) || samples <= 0) return null;
                bucket.Samples = samples;
                bucket.CpuSamples = ParseInt(map, "cpu_samples", samples);
                bucket.GpuSamples = ParseInt(map, "gpu_samples", samples);
                bucket.RamSamples = ParseInt(map, "ram_samples", 0);
                bucket.NetSamples = ParseInt(map, "net_samples", 0);
                bucket.DiskSamples = ParseInt(map, "disk_samples", 0);
                bucket.GpuUtilSamples = ParseInt(map, "gpu_util_samples", 0);
                bucket.GpuVramSamples = ParseInt(map, "gpu_vram_samples", 0);
                bucket.GpuTempSamples = ParseInt(map, "gpu_temp_samples", 0);
                bucket.GpuFanSamples = ParseInt(map, "gpu_fan_samples", 0);
                bucket.SumCpu = ParseDouble(map, "sum_cpu", 0);
                bucket.SumGpu = ParseDouble(map, "sum_gpu", 0);
                bucket.SumBase = ParseDouble(map, "sum_base", 0);
                bucket.SumTotal = ParseDouble(map, "sum_total", 0);
                bucket.MinTotal = ParseDouble(map, "min_total", 0);
                bucket.MaxTotal = ParseDouble(map, "max_total", 0);
                bucket.SumRam = ParseDouble(map, "sum_ram", 0);
                bucket.MaxRam = ParseDouble(map, "max_ram", 0);
                bucket.SumNetDownMbps = ParseDouble(map, "sum_net_down_mbps", 0);
                bucket.SumNetUpMbps = ParseDouble(map, "sum_net_up_mbps", 0);
                bucket.SumNetDownBytes = ParseDouble(map, "sum_net_down_bytes", 0);
                bucket.SumNetUpBytes = ParseDouble(map, "sum_net_up_bytes", 0);
                bucket.SumDiskReadMbps = ParseDouble(map, "sum_disk_read_mbps", 0);
                bucket.SumDiskWriteMbps = ParseDouble(map, "sum_disk_write_mbps", 0);
                bucket.SumDiskReadBytes = ParseDouble(map, "sum_disk_read_bytes", 0);
                bucket.SumDiskWriteBytes = ParseDouble(map, "sum_disk_write_bytes", 0);
                bucket.SumGpuUtil = ParseDouble(map, "sum_gpu_util", 0);
                bucket.SumGpuVram = ParseDouble(map, "sum_gpu_vram", 0);
                bucket.SumGpuTemp = ParseDouble(map, "sum_gpu_temp", 0);
                bucket.SumGpuFan = ParseDouble(map, "sum_gpu_fan", 0);
                bucket.ActiveSeconds = ParseInt(map, "active_seconds", 0);
                bucket.IdleSeconds = ParseInt(map, "idle_seconds", 0);
                bucket.UnknownSeconds = ParseInt(map, "unknown_seconds", samples);
                bucket.ActiveKwh = ParseDouble(map, "active_kwh", 0);
                bucket.IdleKwh = ParseDouble(map, "idle_kwh", 0);
                bucket.UnknownKwh = ParseDouble(map, "unknown_kwh", 0);
                return bucket;
            }
            catch
            {
                return null;
            }
        }

        private static int ParseInt(Dictionary<string, string> map, string key, int fallback)
        {
            string v;
            int parsed;
            if (map.TryGetValue(key, out v) && int.TryParse(v, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed)) return parsed;
            return fallback;
        }

        private static double ParseDouble(Dictionary<string, string> map, string key, double fallback)
        {
            string v;
            double parsed;
            if (map.TryGetValue(key, out v) && double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out parsed)) return parsed;
            return fallback;
        }
    }

    public static class JsonUtil
    {
        public static string Escape(string value)
        {
            if (value == null) return "";
            var sb = new StringBuilder(value.Length + 8);
            foreach (char c in value)
            {
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        public static bool TryGetNumber(string json, string key, out double value)
        {
            value = 0;
            if (json == null) return false;
            string token = "\"" + key + "\"";
            int i = json.IndexOf(token, StringComparison.Ordinal);
            if (i < 0) return false;
            i = json.IndexOf(':', i + token.Length);
            if (i < 0) return false;
            i++;
            while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            int start = i;
            while (i < json.Length && (char.IsDigit(json[i]) || json[i] == '.' || json[i] == '-' || json[i] == '+' || json[i] == 'e' || json[i] == 'E')) i++;
            if (i <= start) return false;
            return double.TryParse(json.Substring(start, i - start), NumberStyles.Float, CultureInfo.InvariantCulture, out value);
        }

        public static bool TryGetBool(string json, string key, out bool value)
        {
            value = false;
            if (json == null) return false;
            string token = "\"" + key + "\"";
            int i = json.IndexOf(token, StringComparison.Ordinal);
            if (i < 0) return false;
            i = json.IndexOf(':', i + token.Length);
            if (i < 0) return false;
            i++;
            while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            if (i + 4 <= json.Length && string.Compare(json, i, "true", 0, 4, StringComparison.OrdinalIgnoreCase) == 0) { value = true; return true; }
            if (i + 5 <= json.Length && string.Compare(json, i, "false", 0, 5, StringComparison.OrdinalIgnoreCase) == 0) { value = false; return true; }
            return false;
        }

        public static bool TryGetString(string json, string key, out string value)
        {
            value = null;
            if (json == null) return false;
            string token = "\"" + key + "\"";
            int i = json.IndexOf(token, StringComparison.Ordinal);
            if (i < 0) return false;
            i = json.IndexOf(':', i + token.Length);
            if (i < 0) return false;
            i++;
            while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            if (i >= json.Length || json[i] != '"') return false;
            i++;
            var sb = new StringBuilder();
            while (i < json.Length)
            {
                char c = json[i++];
                if (c == '\\' && i < json.Length)
                {
                    char e = json[i++];
                    if (e == 'n') sb.Append('\n');
                    else if (e == 'r') sb.Append('\r');
                    else if (e == 't') sb.Append('\t');
                    else sb.Append(e);
                }
                else if (c == '"')
                {
                    value = sb.ToString();
                    return true;
                }
                else
                {
                    sb.Append(c);
                }
            }
            return false;
        }

        public static string GetString(string json, string key)
        {
            string value;
            return TryGetString(json, key, out value) ? value : null;
        }
    }

    public static class AtomicFile
    {
        public static void WriteAllText(string path, string content)
        {
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
            string tmp = path + ".tmp";
            File.WriteAllText(tmp, content, new UTF8Encoding(false));
            try
            {
                if (File.Exists(path)) File.Delete(path);
                File.Move(tmp, path);
            }
            catch
            {
                try { File.Copy(tmp, path, true); File.Delete(tmp); } catch { }
            }
        }

    }
}
