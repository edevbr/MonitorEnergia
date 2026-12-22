using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace MonitorEnergia
{
    // Mostra o que este PC expõe e escreve um perfil pronto para revisar e contribuir.
    // Não inclui nome da máquina, usuário nem número de série.
    internal static class Diagnostics
    {
        public static int Run(AppPaths paths, string output)
        {
            var logger = new Logger(Path.Combine(Path.GetTempPath(), "monitorenergia-diagnostico.log"));
            var watch = Stopwatch.StartNew();
            using (var sensors = new SensorReader(PcProfile.LoadAll(paths.PcsDir, logger)))
            {
                sensors.Open();
                foreach (var kv in sensors.Hardware) Console.WriteLine(kv.Key.PadRight(10) + (string.IsNullOrEmpty(kv.Value) ? "não encontrado" : kv.Value));
                Console.WriteLine("perfil".PadRight(10) + sensors.Profile.Id + " (" + sensors.Profile.Name + ")");
                Console.WriteLine("abertura".PadRight(10) + watch.ElapsedMilliseconds + " ms");
                Console.WriteLine(sensors.DescribeSensors());

                using (var metrics = new SystemMetricsCollector())
                using (var sampler = new ProcessSampler())
                {
                    metrics.Read(1);
                    sampler.Sample();
                    sensors.Read();
                    System.Threading.Thread.Sleep(1000);
                    PowerSample power = sensors.Read();
                    Console.WriteLine("Leitura agora: CPU " + Watts(power.CpuValid, power.CpuWatts) + ", GPU " + Watts(power.GpuValid, power.GpuWatts) + ", base " + sensors.Profile.BaseWatts + " W");
                    if (!power.CpuValid) Console.WriteLine("CPU sem leitura: rode como administrador e confira se o driver PawnIO está instalado.");

                    var process = Process.GetCurrentProcess();
                    Console.WriteLine("\nCusto de cada leitura, em tempo de CPU (média de 20):");
                    double each = Cost(process, "sensores", 20, delegate { sensors.Read(); });
                    each += Cost(process, "memória, rede e disco", 20, delegate { metrics.Read(1); });
                    each += Cost(process, "programas (a cada 5 s)", 20, delegate { sampler.Sample(); sampler.UpdateTop(50, 20, 20); }) / 5;
                    Console.WriteLine("Total: " + each.ToString("0.0", CultureInfo.InvariantCulture) + " ms por segundo, " + (each / 10).ToString("0.0", CultureInfo.InvariantCulture) + "% de um núcleo");
                }

                string cpu = sensors.Hardware["cpu"] ?? "", gpu = (sensors.Hardware["gpu"] ?? "").Split('+')[0].Trim();
                string id = Regex.Replace((Short(cpu) + "-" + Short(gpu)).ToLowerInvariant(), "[^a-z0-9]+", "-").Trim('-');
                string file = output ?? id + ".json";
                File.WriteAllText(file, Template(sensors, id, Short(cpu), Short(gpu)), new UTF8Encoding(false));
                Console.WriteLine("\nPerfil sugerido gravado em " + Path.GetFullPath(file) + "\nRevise, teste e envie seguindo o CONTRIBUTING.md.");
            }
            return 0;
        }

        private static string Watts(bool valid, double value)
        {
            return valid ? value.ToString("0.0", CultureInfo.InvariantCulture) + " W" : "sem leitura";
        }

        private static double Cost(Process process, string name, int times, Action action)
        {
            process.Refresh();
            var before = process.TotalProcessorTime;
            for (int i = 0; i < times; i++) action();
            process.Refresh();
            double ms = (process.TotalProcessorTime - before).TotalMilliseconds / times;
            Console.WriteLine("  " + name.PadRight(26) + ms.ToString("0.0", CultureInfo.InvariantCulture) + " ms");
            return ms;
        }

        private static string Short(string name)
        {
            name = Regex.Replace(name, @"\((R|TM)\)|NVIDIA|GeForce|AMD|Intel|Radeon(?= RX)|with .*|CPU|@.*|\d+-Core Processor|Processor|Graphics", "", RegexOptions.IgnoreCase);
            return Regex.Replace(name, @"\s+", " ").Trim();
        }

        private static string Template(SensorReader sensors, string id, string cpu, string gpu)
        {
            var when = new List<string>();
            if (cpu.Length > 0) when.Add("    \"cpu\": \"" + JsonUtil.Escape(cpu) + "\"");
            if (gpu.Length > 0) when.Add("    \"gpu\": \"" + JsonUtil.Escape(gpu) + "\"");
            var names = new List<string>();
            foreach (var kv in sensors.Used())
                names.Add("    \"" + kv.Key + "\": [\"" + JsonUtil.Escape(kv.Value) + "\"]");
            return "{\n  \"id\": \"" + id + "\",\n"
                + "  \"nome\": \"" + JsonUtil.Escape((cpu + " e " + gpu).Trim(' ', 'e')) + "\",\n"
                + "  \"autor\": \"seu-usuario-do-github\",\n"
                + "  \"quando\": {\n" + string.Join(",\n", when.ToArray()) + "\n  },\n"
                + "  \"gpu\": \"" + JsonUtil.Escape(gpu) + "\",\n"
                + "  \"sensores\": {\n" + string.Join(",\n", names.ToArray()) + "\n  },\n"
                + "  \"base_w\": " + sensors.Profile.BaseWatts.ToString("0.#", CultureInfo.InvariantCulture) + ",\n"
                + "  \"testado\": {\n    \"windows\": \"" + Environment.OSVersion.Version.Build + "\",\n"
                + "    \"data\": \"" + DateTime.Now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) + "\",\n"
                + "    \"observacoes\": \"Conte como você conferiu os valores e de onde tirou a base_w.\"\n  }\n}\n";
        }
    }
}
