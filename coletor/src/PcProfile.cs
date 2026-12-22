using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace MonitorEnergia
{
    // Um perfil diz quais sensores ler em um PC e quanto gasta o que não tem sensor.
    // Os perfis ficam em coletor/pcs e vão dentro do executável. Um .json em
    // C:\ProgramData\MonitorEnergia\pcs também vale, para testar sem recompilar.
    public sealed class PcProfile
    {
        public string Id;
        public string Name;
        public string Gpu = "";
        public double BaseWatts = 29;
        public readonly Dictionary<string, string> When = new Dictionary<string, string>();
        public readonly Dictionary<string, List<string>> Sensors = new Dictionary<string, List<string>>();

        public static PcProfile Parse(string json)
        {
            var root = (Dictionary<string, object>)new JavaScriptSerializer().DeserializeObject(json);
            var p = new PcProfile();
            p.Id = Convert.ToString(root["id"]);
            p.Name = root.ContainsKey("nome") ? Convert.ToString(root["nome"]) : p.Id;
            if (root.ContainsKey("gpu")) p.Gpu = Convert.ToString(root["gpu"]);
            if (root.ContainsKey("base_w")) p.BaseWatts = Convert.ToDouble(root["base_w"]);
            if (root.ContainsKey("quando"))
                foreach (var kv in (Dictionary<string, object>)root["quando"]) p.When[kv.Key] = Convert.ToString(kv.Value);
            if (root.ContainsKey("sensores"))
                foreach (var kv in (Dictionary<string, object>)root["sensores"])
                {
                    var names = new List<string>();
                    foreach (object name in (object[])kv.Value) names.Add(Convert.ToString(name));
                    p.Sensors[kv.Key] = names;
                }
            return p;
        }

        // Todas as condições precisam bater; vence o perfil mais específico. -1 = não combina.
        public int Score(IDictionary<string, string> hardware)
        {
            int score = 0;
            foreach (var kv in When)
            {
                string actual;
                if (!hardware.TryGetValue(kv.Key, out actual) || actual == null) return -1;
                if (actual.IndexOf(kv.Value, StringComparison.OrdinalIgnoreCase) < 0) return -1;
                score += 1000 + kv.Value.Length;
            }
            return score;
        }

        public static PcProfile Choose(IEnumerable<PcProfile> profiles, IDictionary<string, string> hardware)
        {
            PcProfile best = null;
            int bestScore = -1;
            foreach (var p in profiles)
            {
                int score = p.Score(hardware);
                // Em empate vale o último, que é o da pasta do usuário.
                if (score >= 0 && score >= bestScore) { best = p; bestScore = score; }
            }
            return best;
        }

        public static List<PcProfile> LoadAll(string userDir, Logger logger)
        {
            var list = new List<PcProfile>();
            var asm = Assembly.GetExecutingAssembly();
            foreach (string name in asm.GetManifestResourceNames())
            {
                if (!name.StartsWith("pcs/", StringComparison.Ordinal)) continue;
                using (var reader = new StreamReader(asm.GetManifestResourceStream(name), Encoding.UTF8)) list.Add(Parse(reader.ReadToEnd()));
            }
            if (Directory.Exists(userDir))
            {
                foreach (string file in Directory.GetFiles(userDir, "*.json"))
                {
                    try { list.Add(Parse(File.ReadAllText(file, Encoding.UTF8))); }
                    catch (Exception ex) { logger.Error("Perfil ignorado, " + file + ": " + ex.Message); }
                }
            }
            return list;
        }

        public static void ReadBoard(IDictionary<string, string> hardware)
        {
            try
            {
                using (var key = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\BIOS"))
                {
                    if (key == null) return;
                    hardware["placa_mae"] = (key.GetValue("BaseBoardManufacturer") + " " + key.GetValue("BaseBoardProduct")).Trim();
                    hardware["modelo"] = (key.GetValue("SystemManufacturer") + " " + key.GetValue("SystemProductName")).Trim();
                }
            }
            catch { }
        }
    }
}
