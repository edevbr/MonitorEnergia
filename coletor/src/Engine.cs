using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Threading;

namespace MonitorEnergia
{
    public static class CollectorEngine
    {
        private static DateTimeOffset CurrentHourStart(DateTimeOffset now)
        {
            return new DateTimeOffset(now.Year, now.Month, now.Day, now.Hour, 0, 0, now.Offset);
        }

        private static void AddNum(StringBuilder sb, string key, bool valid, double value, string fmt)
        {
            sb.Append(",\"").Append(key).Append("\":");
            if (!valid || double.IsNaN(value) || double.IsInfinity(value)) sb.Append("null");
            else sb.Append(value.ToString(fmt, CultureInfo.InvariantCulture));
        }

        private static void AddNumOpt(StringBuilder sb, string key, double? value, string fmt)
        {
            if (value.HasValue) AddNum(sb, key, true, value.Value, fmt);
            else sb.Append(",\"").Append(key).Append("\":null");
        }

        private static void AddArray(StringBuilder sb, string key, List<double> values, string fmt)
        {
            sb.Append(",\"").Append(key).Append("\":[");
            bool first = true;
            foreach (double v in values)
            {
                if (!first) sb.Append(',');
                sb.Append(v.ToString(fmt, CultureInfo.InvariantCulture));
                first = false;
            }
            sb.Append("]");
        }

        private static void AddProcesses(StringBuilder sb, IList<ProcessEstimate> procs)
        {
            sb.Append(",\"processes\":[");
            if (procs != null)
            {
                bool first = true;
                foreach (var p in procs)
                {
                    if (!first) sb.Append(',');
                    sb.Append(p.ToJson());
                    first = false;
                }
            }
            sb.Append("]");
        }

        private static string BuildLiveJson(DateTimeOffset now, HourBucket bucket, PowerSample power, SampleMetrics m,
            string sessionState, double baseW,
            List<double> recentTotal, List<double> recentMem, List<double> recentNet, List<double> recentGpu,
            List<double> recentDiskWrite, List<double> recentDiskRead, IList<ProcessEstimate> processes)
        {
            var sb = new StringBuilder(2600);
            sb.Append("{\"updated_at\":\"").Append(now.ToString("yyyy-MM-ddTHH:mm:sszzz", CultureInfo.InvariantCulture)).Append("\"");
            sb.Append(",\"hour_start\":\"").Append(HourBucket.FormatHour(bucket.HourStart)).Append("\"");
            sb.Append(",\"samples_this_hour\":").Append(bucket.Samples.ToString(CultureInfo.InvariantCulture));
            AddNum(sb, "now_cpu_w", power.CpuValid, power.CpuWatts, "0.##");
            AddNum(sb, "now_gpu_w", power.GpuValid, power.GpuWatts, "0.##");
            AddNum(sb, "now_base_w", true, baseW, "0.##");
            double nowTotal = (power.CpuValid ? power.CpuWatts : 0.0) + (power.GpuValid ? power.GpuWatts : 0.0) + baseW;
            AddNum(sb, "now_total_w", true, nowTotal, "0.##");
            if (bucket.CpuSamples > 0) AddNum(sb, "avg_cpu_w", true, bucket.AvgCpu, "0.##"); else sb.Append(",\"avg_cpu_w\":null");
            if (bucket.GpuSamples > 0) AddNum(sb, "avg_gpu_w", true, bucket.AvgGpu, "0.##"); else sb.Append(",\"avg_gpu_w\":null");
            if (bucket.Samples > 0)
            {
                AddNum(sb, "avg_base_w", true, bucket.AvgBase, "0.##");
                AddNum(sb, "avg_total_w", true, bucket.AvgTotal, "0.##");
                AddNum(sb, "min_w", true, bucket.MinTotal, "0.##");
                AddNum(sb, "max_w", true, bucket.MaxTotal, "0.##");
            }
            else
            {
                sb.Append(",\"avg_base_w\":null,\"avg_total_w\":null,\"min_w\":null,\"max_w\":null");
            }
            AddNum(sb, "energy_kwh_this_hour", true, bucket.EnergyKwh, "0.#####");

            if (bucket.RamSamples > 0) AddNum(sb, "avg_ram_gb", true, bucket.SumRam / bucket.RamSamples, "0.###"); else sb.Append(",\"avg_ram_gb\":null");
            if (bucket.RamSamples > 0) AddNum(sb, "max_ram_gb", true, bucket.MaxRam, "0.###"); else sb.Append(",\"max_ram_gb\":null");
            AddNum(sb, "memory_gb", m.MemoryValid, m.MemoryUsedGb, "0.###");
            AddNum(sb, "memory_total_gb", m.MemoryValid, m.MemoryTotalGb, "0.###");
            AddNum(sb, "memory_pct", m.MemoryValid, m.MemoryPct, "0.#");
            AddNum(sb, "memory_free_gb", m.MemoryValid, m.MemoryFreeGb, "0.###");

            AddNum(sb, "net_down_mbps", m.NetValid, m.NetDownMbps, "0.###");
            AddNum(sb, "net_up_mbps", m.NetValid, m.NetUpMbps, "0.###");
            sb.Append(",\"interfaces\":").Append(m.Interfaces == null ? "null" : "\"" + JsonUtil.Escape(m.Interfaces) + "\"");
            if (bucket.NetSamples > 0)
            {
                AddNum(sb, "net_down_gb_hour", true, bucket.SumNetDownBytes / 1e9, "0.#####");
                AddNum(sb, "net_up_gb_hour", true, bucket.SumNetUpBytes / 1e9, "0.#####");
            }
            else
            {
                sb.Append(",\"net_down_gb_hour\":null,\"net_up_gb_hour\":null");
            }
            AddNum(sb, "disk_read_mbps", m.DiskCounterValid, m.DiskReadMbps, "0.###");
            AddNum(sb, "disk_write_mbps", m.DiskCounterValid, m.DiskWriteMbps, "0.###");
            if (bucket.DiskSamples > 0)
            {
                AddNum(sb, "disk_read_gb_hour", true, bucket.SumDiskReadBytes / 1e9, "0.#####");
                AddNum(sb, "disk_write_gb_hour", true, bucket.SumDiskWriteBytes / 1e9, "0.#####");
            }
            else
            {
                sb.Append(",\"disk_read_gb_hour\":null,\"disk_write_gb_hour\":null");
            }
            AddNum(sb, "disk_free_gb", m.DiskSpaceValid, m.DiskFreeGb, "0.#");
            AddNum(sb, "disk_total_gb", m.DiskSpaceValid, m.DiskTotalGb, "0.#");

            AddNum(sb, "gpu_util_pct", power.GpuUtilValid, power.GpuUtilPct, "0.##");
            AddNum(sb, "gpu_vram_gb", power.GpuVramValid, power.GpuVramGb, "0.###");
            AddNum(sb, "gpu_vram_total_gb", power.GpuVramTotalValid, power.GpuVramTotalGb, "0.###");
            AddNum(sb, "gpu_temp_c", power.GpuTempValid, power.GpuTempC, "0.#");
            AddNum(sb, "gpu_fan_pct", power.GpuFanValid, power.GpuFanPct, "0.#");
            if (bucket.GpuUtilSamples > 0) AddNum(sb, "avg_gpu_util_pct", true, bucket.SumGpuUtil / bucket.GpuUtilSamples, "0.##"); else sb.Append(",\"avg_gpu_util_pct\":null");
            if (bucket.GpuVramSamples > 0) AddNum(sb, "avg_gpu_vram_gb", true, bucket.SumGpuVram / bucket.GpuVramSamples, "0.###"); else sb.Append(",\"avg_gpu_vram_gb\":null");
            if (bucket.GpuTempSamples > 0) AddNum(sb, "avg_gpu_temp_c", true, bucket.SumGpuTemp / bucket.GpuTempSamples, "0.#"); else sb.Append(",\"avg_gpu_temp_c\":null");
            if (bucket.GpuFanSamples > 0) AddNum(sb, "avg_gpu_fan_pct", true, bucket.SumGpuFan / bucket.GpuFanSamples, "0.#"); else sb.Append(",\"avg_gpu_fan_pct\":null");

            sb.Append(",\"state\":\"").Append(JsonUtil.Escape(sessionState)).Append("\"");
            sb.Append(",\"active_seconds\":").Append(bucket.ActiveSeconds.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"idle_seconds\":").Append(bucket.IdleSeconds.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"unknown_seconds\":").Append(bucket.UnknownSeconds.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"active_kwh\":").Append(bucket.ActiveKwh.ToString("0.#####", CultureInfo.InvariantCulture));
            sb.Append(",\"idle_kwh\":").Append(bucket.IdleKwh.ToString("0.#####", CultureInfo.InvariantCulture));
            sb.Append(",\"unknown_kwh\":").Append(bucket.UnknownKwh.ToString("0.#####", CultureInfo.InvariantCulture));
            AddProcesses(sb, processes);
            AddArray(sb, "recent_total_w", recentTotal, "0.#");
            AddArray(sb, "recent_memory_gb", recentMem, "0.###");
            AddArray(sb, "recent_net_mbps", recentNet, "0.###");
            AddArray(sb, "recent_gpu_w", recentGpu, "0.##");
            AddArray(sb, "recent_disk_write_mbps", recentDiskWrite, "0.###");
            AddArray(sb, "recent_disk_read_mbps", recentDiskRead, "0.###");
            sb.Append("}");
            return sb.ToString();
        }

        private static void AddRecent(List<double> list, double value, bool valid)
        {
            if (!valid || double.IsNaN(value) || double.IsInfinity(value)) return;
            list.Add(value);
            while (list.Count > 60) list.RemoveAt(0);
        }

        public static void Run(AppPaths paths, CollectorConfig cfg, Logger logger, ManualResetEvent stop)
        {
            paths.EnsureBase();
            bool created;
            using (var mutex = new Mutex(true, "Global\\MonitorEnergiaColetor", out created))
            {
                if (!created)
                {
                    logger.Info("Ja existe um coletor em execucao. Encerrando esta instancia.");
                    return;
                }
                var profiles = PcProfile.LoadAll(paths.PcsDir, logger);
                var sensors = new SensorReader(profiles);
                bool sensorsOpen = false;
                try
                {
                    sensors.Open();
                    sensorsOpen = true;
                    logger.Info("Sensores: " + sensors.Summary);
                }
                catch (Exception ex)
                {
                    logger.Error("Falha ao abrir sensores: " + ex.Message);
                }
                PcProfile profile = sensors.Profile ?? PcProfile.Choose(profiles, new Dictionary<string, string>());
                double baseWatts = cfg.BaseWatts >= 0 ? cfg.BaseWatts : profile.BaseWatts;
                IReadingSink sink = cfg.IsLocal
                    ? (IReadingSink)new LocalSite(cfg, paths, logger, profile, baseWatts)
                    : new ServerUploader(cfg, paths.PendingDir, logger);
                var bucket = new HourBucket(CurrentHourStart(DateTimeOffset.Now));
                var saved = HourBucket.TryLoadState(paths.Checkpoint);
                if (saved != null)
                {
                    DateTimeOffset currentHour = CurrentHourStart(DateTimeOffset.Now);
                    if (saved.HourStart == currentHour)
                    {
                        bucket = saved;
                        logger.Info("Retomando hora em curso " + HourBucket.FormatHour(bucket.HourStart) + " com " + bucket.Samples + " amostras.");
                    }
                    else if (saved.HourStart < currentHour)
                    {
                        sink.EnqueueHour(saved.HourStart, saved.ToRecordJson(null));
                        logger.Info("Hora interrompida gravada: " + HourBucket.FormatHour(saved.HourStart) + " com " + saved.Samples + " amostras.");
                        TryDelete(paths.Checkpoint);
                    }
                    else
                    {
                        TryDelete(paths.Checkpoint);
                    }
                }

                var metrics = new SystemMetricsCollector();
                var sampler = new ProcessSampler();
                var session = new SessionStateMonitor(paths.Session);
                sink.Start();

                var recentTotal = new List<double>(61);
                var recentMem = new List<double>(61);
                var recentNet = new List<double>(61);
                var recentGpu = new List<double>(61);
                var recentDiskWrite = new List<double>(61);
                var recentDiskRead = new List<double>(61);

                int tick = 0;
                int sensorErrors = 0;
                double lastCpuW = 0;
                double lastGpuW = 0;
                double lastMemGb = 0;
                long lastCheckpointTicks = Stopwatch.GetTimestamp();
                long checkpointInterval = Math.Max(5, cfg.CheckpointSeconds) * Stopwatch.Frequency;
                var sw = Stopwatch.StartNew();
                double lastElapsed = 0;
                long nextTick = sw.ElapsedMilliseconds + 1000;

                try
                {
                    while (true)
                    {
                        if (stop.WaitOne(0)) break;
                        DateTimeOffset now = DateTimeOffset.Now;
                        DateTimeOffset hourStart = CurrentHourStart(now);
                        if (bucket.HourStart != hourStart)
                        {
                            if (bucket.Samples > 0)
                            {
                                double procCpu = bucket.CpuSamples > 0 ? bucket.AvgCpu : lastCpuW;
                                double procGpu = bucket.GpuSamples > 0 ? bucket.AvgGpu : lastGpuW;
                                var top = sampler.UpdateTop(procCpu, procGpu, lastMemGb);
                                string record = bucket.ToRecordJson(top);
                                sink.EnqueueHour(bucket.HourStart, record);
                                logger.Info("Hora fechada: " + HourBucket.FormatHour(bucket.HourStart) + ", amostras=" + bucket.Samples + ", media=" + bucket.AvgTotal.ToString("0.##", CultureInfo.InvariantCulture) + " W.");
                            }
                            bucket.Reset(hourStart);
                            TryDelete(paths.Checkpoint);
                        }

                        double elapsed = sw.Elapsed.TotalSeconds - lastElapsed;
                        lastElapsed = sw.Elapsed.TotalSeconds;
                        if (elapsed <= 0.05) elapsed = 1.0;
                        if (elapsed > 10) elapsed = 10;

                        PowerSample power = new PowerSample();
                        if (sensorsOpen)
                        {
                            try
                            {
                                power = sensors.Read();
                                if (sensorErrors > 0)
                                {
                                    logger.Info("Leitura de sensores normalizada.");
                                    sensorErrors = 0;
                                }
                            }
                            catch (Exception ex)
                            {
                                sensorErrors++;
                                logger.Error("Erro na leitura dos sensores: " + ex.Message);
                                if (sensorErrors >= 5)
                                {
                                    try { sensors.Dispose(); sensors.Open(); logger.Info("Sensores reabertos."); } catch { }
                                }
                            }
                        }
                        SampleMetrics m = metrics.Read(elapsed);
                        m.Power = power;
                        string sessionState = session.Read(cfg.IdleMinutes);
                        if (power.CpuValid) lastCpuW = power.CpuWatts;
                        if (power.GpuValid) lastGpuW = power.GpuWatts;
                        if (m.MemoryValid) lastMemGb = m.MemoryUsedGb;

                        bucket.AddRich(power.CpuValid ? power.CpuWatts : 0, power.CpuValid,
                            power.GpuValid ? power.GpuWatts : 0, power.GpuValid, baseWatts,
                            m.MemoryValid ? (double?)m.MemoryUsedGb : null,
                            m.NetValid ? (double?)m.NetDownBytes : null,
                            m.NetValid ? (double?)m.NetUpBytes : null,
                            m.NetValid ? (double?)m.NetDownMbps : null,
                            m.NetValid ? (double?)m.NetUpMbps : null,
                            m.DiskCounterValid ? (double?)m.DiskReadBytes : null,
                            m.DiskCounterValid ? (double?)m.DiskWriteBytes : null,
                            m.DiskCounterValid ? (double?)m.DiskReadMbps : null,
                            m.DiskCounterValid ? (double?)m.DiskWriteMbps : null,
                            power.GpuUtilValid ? (double?)power.GpuUtilPct : null,
                            power.GpuVramValid ? (double?)power.GpuVramGb : null,
                            power.GpuTempValid ? (double?)power.GpuTempC : null,
                            power.GpuFanValid ? (double?)power.GpuFanPct : null,
                            sessionState);

                        double sampleTotal = (power.CpuValid ? power.CpuWatts : 0.0) + (power.GpuValid ? power.GpuWatts : 0.0) + baseWatts;
                        if (m.DiskSpaceValid) { bucket.DiskFreeGb = m.DiskFreeGb; bucket.DiskTotalGb = m.DiskTotalGb; }
                        AddRecent(recentTotal, sampleTotal, true);
                        AddRecent(recentMem, m.MemoryUsedGb, m.MemoryValid);
                        AddRecent(recentNet, m.NetDownMbps + m.NetUpMbps, m.NetValid);
                        AddRecent(recentGpu, power.GpuWatts, power.GpuValid);
                        AddRecent(recentDiskWrite, m.DiskWriteMbps, m.DiskCounterValid);
                        AddRecent(recentDiskRead, m.DiskReadMbps, m.DiskCounterValid);

                        tick++;
                        if (tick == 1 || tick % 5 == 0)
                        {
                            sampler.Sample();
                            double procCpu = bucket.CpuSamples > 0 ? bucket.AvgCpu : lastCpuW;
                            double procGpu = bucket.GpuSamples > 0 ? bucket.AvgGpu : lastGpuW;
                            sampler.UpdateTop(procCpu, procGpu, lastMemGb);
                        }
                        IList<ProcessEstimate> topProcs = sampler.Latest;
                        string liveJson = BuildLiveJson(now, bucket, power, m, sessionState, baseWatts,
                            recentTotal, recentMem, recentNet, recentGpu, recentDiskWrite, recentDiskRead, topProcs);
                        sink.SetLive(liveJson, hourStart, now.Minute * 60 + now.Second, sampleTotal);

                        long nowTicks = Stopwatch.GetTimestamp();
                        if (nowTicks - lastCheckpointTicks >= checkpointInterval)
                        {
                            bucket.SaveState(paths.Checkpoint);
                            lastCheckpointTicks = nowTicks;
                        }

                        long wait = nextTick - sw.ElapsedMilliseconds;
                        if (wait > 0)
                        {
                            if (stop.WaitOne((int)wait)) break;
                        }
                        nextTick += 1000;
                        if (nextTick < sw.ElapsedMilliseconds - 1000) nextTick = sw.ElapsedMilliseconds + 1000;
                    }
                }
                finally
                {
                    try { if (bucket.Samples > 0) bucket.SaveState(paths.Checkpoint); } catch { }
                    try { sink.Dispose(); } catch { }
                    try { sensors.Dispose(); } catch { }
                    try { metrics.Dispose(); } catch { }
                    try { sampler.Dispose(); } catch { }
                    logger.Info("Coletor encerrado.");
                }
            }
        }

        private static void TryDelete(string path)
        {
            try { if (System.IO.File.Exists(path)) System.IO.File.Delete(path); } catch { }
        }
    }
}
