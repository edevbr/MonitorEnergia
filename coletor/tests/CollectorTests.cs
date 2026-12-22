using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace MonitorEnergia.Tests
{
    internal static class CollectorTests
    {
        private static int _failures;

        private static void Check(bool condition, string message)
        {
            if (!condition)
            {
                _failures++;
                Console.WriteLine("FALHOU: " + message);
            }
            else
            {
                Console.WriteLine("ok: " + message);
            }
        }

        private static bool Near(double a, double b, double eps)
        {
            return Math.Abs(a - b) <= eps;
        }

        private static void TestLocalHours(string dir, DateTimeOffset start, string json)
        {
            var paths = new AppPaths { DataDir = dir };
            string file = Path.Combine(dir, "hours.jsonl");
            var logger = new Logger(Path.Combine(dir, "teste.log"));
            using (var site = new LocalSite(new CollectorConfig(), paths, logger, Profile("teste", "{}"), 29))
            {
                site.EnqueueHour(start, json);
                File.AppendAllText(file, "{\"hour_start\":\"2026-12-15T1");
                site.EnqueueHour(start.AddHours(1), json);
            }
            string[] lines = File.ReadAllLines(file, Encoding.UTF8);
            Check(lines.Length == 3 && lines[0] == json && lines[2] == json, "queda de energia no meio da escrita so perde a linha cortada");

            string withProcesses = "{\"a\":1,\"processes\":[{\"name\":\"x],y\",\"watts\":1}],\"saved_at\":\"z\"}";
            Check(LocalSite.WithoutProcesses(withProcesses) == "{\"a\":1,\"saved_at\":\"z\"}", "historico antigo sem programas, mesmo com colchete no nome");
            Check(LocalSite.WithoutProcesses(json) == json || json.Contains("processes"), "linha sem programas fica igual");
        }

        private static PcProfile Profile(string id, string when)
        {
            return PcProfile.Parse("{\"id\":\"" + id + "\",\"quando\":" + when + ",\"sensores\":{\"cpu_w\":[\"Package\"]},\"base_w\":18.5}");
        }

        private static void TestProfiles(string dir)
        {
            var hardware = new Dictionary<string, string> { { "cpu", "Intel Core i5-12400F" }, { "gpu", "NVIDIA GeForce RTX 3060" } };
            var generic = Profile("generico", "{}");
            var cpuOnly = Profile("so-cpu", "{\"cpu\":\"i5-12400F\"}");
            var both = Profile("cpu-e-gpu", "{\"cpu\":\"i5-12400f\",\"gpu\":\"RTX 3060\"}");
            var other = Profile("outro", "{\"cpu\":\"i5-12400F\",\"gpu\":\"RTX 4090\"}");
            Check(PcProfile.Choose(new[] { both, generic, cpuOnly, other }, hardware) == both, "vence o perfil mais especifico");
            Check(PcProfile.Choose(new[] { generic, other }, hardware) == generic, "sem perfil proprio usa o generico");
            Check(PcProfile.Choose(new[] { cpuOnly, Profile("meu", "{\"cpu\":\"i5-12400F\"}") }, hardware).Id == "meu", "empate: vale o da pasta do usuario");
            Check(Near(both.BaseWatts, 18.5, 0.001), "base_w com decimal");

            File.WriteAllText(Path.Combine(dir, "quebrado.json"), "{ nao e json");
            var all = PcProfile.LoadAll(dir, new Logger(Path.Combine(dir, "teste.log")));
            Check(all.Exists(delegate(PcProfile p) { return p.Id == "generico"; }), "perfis embutidos carregam mesmo com um arquivo quebrado na pasta");
        }

        private static void TestConfig(string dir)
        {
            string path = Path.Combine(dir, "config.json");
            var fresh = CollectorConfig.Load(path);
            Check(fresh.IsLocal && fresh.PanelUrl == "http://localhost:8787/energia", "instalacao nova usa este computador");
            File.WriteAllText(path, "{\"server_url\":\"http://servidor:8787/\",\"token\":\"abc\"}");
            var legacy = CollectorConfig.Load(path);
            Check(!legacy.IsLocal && legacy.Token == "abc" && legacy.PanelUrl == "http://servidor:8787/energia", "config da versao 2 continua enviando ao servidor");
            legacy.TariffRate = 0.95;
            legacy.Save(path);
            var again = CollectorConfig.Load(path);
            Check(!again.IsLocal && again.Token == "abc" && Near(again.TariffRate, 0.95, 0.0001) && again.BaseWatts == -1, "config salva e relida");
        }

        public static int Main()
        {
            CultureInfo.DefaultThreadCurrentCulture = CultureInfo.InvariantCulture;
            string dir = Path.Combine(Path.GetTempPath(), "monitor-energia-tests-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            try
            {
                var start = new DateTimeOffset(2026, 12, 15, 14, 0, 0, TimeSpan.FromHours(-3));
                var bucket = new HourBucket(start);
                for (int i = 0; i < 3600; i++)
                {
                    bucket.Add(50.0, true, 70.0, true, 29.0);
                }
                Check(bucket.Samples == 3600, "3600 amostras acumuladas");
                Check(!bucket.IsPartial, "hora cheia nao e parcial");
                Check(Near(bucket.AvgCpu, 50.0, 0.0001), "media da CPU");
                Check(Near(bucket.AvgGpu, 70.0, 0.0001), "media da GPU");
                Check(Near(bucket.AvgBase, 29.0, 0.0001), "media da Base");
                Check(Near(bucket.AvgTotal, 149.0, 0.0001), "media do total = 50 + 70 + 29");
                Check(Near(bucket.EnergyKwh, 0.149, 0.000001), "energia da hora = 0,149 kWh");
                string json = bucket.ToJsonLine();
                double v;
                Check(JsonUtil.TryGetNumber(json, "total_w", out v) && Near(v, 149.0, 0.001), "JSON total_w");
                Check(JsonUtil.TryGetNumber(json, "energy_kwh", out v) && Near(v, 0.149, 0.00001), "JSON energy_kwh");
                string hs = JsonUtil.GetString(json, "hour_start");
                Check(hs == "2026-12-15T14:00:00-03:00", "hour_start com fuso local: " + hs);
                Check(json.IndexOf("\"partial\":false", StringComparison.Ordinal) >= 0, "JSON partial false");

                var shortBucket = new HourBucket(start);
                for (int i = 0; i < 600; i++) shortBucket.Add(40.0, true, 60.0, true, 29.0);
                Check(shortBucket.IsPartial, "600 amostras marca parcial");
                Check(Near(shortBucket.EnergyKwh, 129.0 * 600 / 3600000.0, 0.0000001), "energia parcial proporcional aos segundos");
                Check(shortBucket.ToJsonLine().IndexOf("\"partial\":true", StringComparison.Ordinal) >= 0, "JSON partial true");

                var invalidBucket = new HourBucket(start);
                invalidBucket.Add(0.0, false, 80.0, true, 29.0);
                invalidBucket.Add(0.0, false, 80.0, true, 29.0);
                Check(Near(invalidBucket.AvgGpu, 80.0, 0.0001), "media GPU quando CPU sem leitura");
                Check(Near(invalidBucket.AvgTotal, 109.0, 0.0001), "total sem CPU = GPU + Base");
                string invalidJson = invalidBucket.ToJsonLine();
                Check(invalidJson.IndexOf("\"cpu_w\":null", StringComparison.Ordinal) >= 0, "CPU sem leitura vira null no JSON");

                string state = Path.Combine(dir, "state.txt");
                Check(bucket.SaveState(state), "estado salvo");
                var loaded = HourBucket.TryLoadState(state);
                Check(loaded != null, "estado carregado");
                Check(loaded != null && loaded.Samples == 3600 && Near(loaded.SumTotal, bucket.SumTotal, 0.0001), "estado preserva somas");
                loaded.Reset(start);
                loaded.Add(50.0, true, 70.0, true, 29.0);
                Check(Near(loaded.AvgTotal, 149.0, 0.0001), "reset limpa a hora");

                TestLocalHours(dir, start, json);
                TestProfiles(dir);
                TestConfig(dir);

                var rich = new HourBucket(start.AddHours(2));
                for (int i = 0; i < 10; i++)
                {
                    rich.AddRich(40.0, true, 20.0, true, 29.0,
                        28.0 + i * 0.1,
                        1000000.0, 100000.0, 0.5, 0.05,
                        2000000.0, 1000000.0, 1.0, 0.5,
                        25.0, 4.2, 55.0, 30.0, "active");
                }
                Check(rich.ActiveSeconds == 10 && rich.IdleSeconds == 0, "estado ativo conta segundos");
                Check(Near(rich.ActiveKwh, rich.EnergyKwh, 0.0000001), "energia ativa acompanha o total");
                Check(Near(rich.MaxRam, 28.9, 0.0001), "pico de memoria");
                Check(Near(rich.SumNetDownBytes, 10000000.0, 0.001), "bytes de rede acumulados");
                Check(Near(rich.SumDiskWriteBytes, 10000000.0, 0.001), "bytes de disco acumulados");
                string richJson = rich.ToRecordJson(null);
                double vv;
                Check(richJson.IndexOf("\"active_seconds\":10", StringComparison.Ordinal) >= 0, "JSON active_seconds");
                Check(JsonUtil.TryGetNumber(richJson, "ram_max_gb", out vv) && Near(vv, 28.9, 0.001), "JSON ram_max_gb");
                Check(JsonUtil.TryGetNumber(richJson, "net_down_gb", out vv) && Near(vv, 0.01, 0.0001), "JSON net_down_gb");
                Check(richJson.IndexOf("\"state\":\"active\"", StringComparison.Ordinal) >= 0, "JSON state active");
                string richState = Path.Combine(dir, "state-rich.txt");
                Check(rich.SaveState(richState), "estado rico salvo");
                var richLoaded = HourBucket.TryLoadState(richState);
                Check(richLoaded != null && richLoaded.ActiveSeconds == 10 && Near(richLoaded.SumRam, rich.SumRam, 0.0001), "estado rico preservado");

                Console.WriteLine(_failures == 0 ? "TODOS OS TESTES PASSARAM" : (_failures + " TESTES FALHARAM"));
                return _failures == 0 ? 0 : 1;
            }
            finally
            {
                try { Directory.Delete(dir, true); } catch { }
            }
        }
    }
}
