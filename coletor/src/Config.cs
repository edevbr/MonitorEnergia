using System;
using System.Globalization;
using System.IO;
using System.Text;

namespace MonitorEnergia
{
    public sealed class AppPaths
    {
        public string RootDir, Config, DataDir, PendingDir, RunDir, LogsDir, PcsDir, Session, Checkpoint, ServiceLog, AgentLog;

        // O programa fica em Program Files, onde só administrador grava: o serviço roda com privilégio alto.
        public static string InstallDir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "MonitorEnergia"); }
        }

        public static string InstalledExe
        {
            get { return Path.Combine(InstallDir, "MonitorEnergia.exe"); }
        }

        public static AppPaths Resolve()
        {
            string root = Environment.GetEnvironmentVariable("MONITORENERGIA_PROGRAMDATA");
            if (string.IsNullOrWhiteSpace(root))
                root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MonitorEnergia");
            var p = new AppPaths();
            p.RootDir = root;
            p.Config = Path.Combine(root, "config.json");
            p.DataDir = Path.Combine(root, "data");
            p.PendingDir = Path.Combine(root, "pending");
            p.RunDir = Path.Combine(root, "run");
            p.LogsDir = Path.Combine(root, "logs");
            p.PcsDir = Path.Combine(root, "pcs");
            p.Session = Path.Combine(p.RunDir, "session.json");
            p.Checkpoint = Path.Combine(root, "current-hour.txt");
            p.ServiceLog = Path.Combine(p.LogsDir, "service.log");
            p.AgentLog = Path.Combine(p.LogsDir, "agent.log");
            return p;
        }

        public void EnsureBase()
        {
            foreach (string dir in new[] { RootDir, DataDir, PendingDir, RunDir, LogsDir, PcsDir }) Directory.CreateDirectory(dir);
        }
    }

    public sealed class CollectorConfig
    {
        public string Mode = "local";
        public int Port = 8787;
        public string ServerUrl = "";
        public string Token = "";
        public string TariffMode = "fixa";
        public double TariffRate;
        public double IcmsRate = 17;
        public double BudgetMonth;
        public double BaseWatts = -1; // -1 = usa o valor do perfil do PC
        public int IdleMinutes = 15;
        public int CheckpointSeconds = 60;

        public bool IsLocal
        {
            get { return Mode != "server"; }
        }

        public string PanelUrl
        {
            get { return (IsLocal ? "http://localhost:" + Port : ServerUrl.TrimEnd('/')) + "/energia"; }
        }

        public static CollectorConfig Load(string path)
        {
            var c = new CollectorConfig();
            if (!File.Exists(path)) return c;
            string json = File.ReadAllText(path, Encoding.UTF8);
            string s;
            double v;
            if (JsonUtil.TryGetString(json, "server_url", out s)) c.ServerUrl = s.Trim();
            // Instalações da versão 2 não têm "mode" e sempre enviavam para um servidor.
            if (JsonUtil.TryGetString(json, "mode", out s)) c.Mode = s == "server" ? "server" : "local";
            else if (c.ServerUrl.Length > 0) c.Mode = "server";
            if (JsonUtil.TryGetString(json, "token", out s)) c.Token = s.Trim();
            if (JsonUtil.TryGetString(json, "tariff_mode", out s)) c.TariffMode = s == "celesc" ? "celesc" : "fixa";
            if (JsonUtil.TryGetNumber(json, "port", out v) && v >= 1 && v <= 65535) c.Port = (int)v;
            if (JsonUtil.TryGetNumber(json, "tariff_rspkwh", out v) && v >= 0) c.TariffRate = v;
            if (JsonUtil.TryGetNumber(json, "icms_rate", out v) && v >= 0 && v < 100) c.IcmsRate = v;
            if (JsonUtil.TryGetNumber(json, "budget_month", out v) && v >= 0) c.BudgetMonth = v;
            if (JsonUtil.TryGetNumber(json, "base_w", out v)) c.BaseWatts = v;
            if (JsonUtil.TryGetNumber(json, "idle_minutes", out v) && v >= 1) c.IdleMinutes = (int)v;
            if (JsonUtil.TryGetNumber(json, "checkpoint_seconds", out v) && v >= 5) c.CheckpointSeconds = (int)v;
            return c;
        }

        private static string N(double v)
        {
            return v.ToString("0.######", CultureInfo.InvariantCulture);
        }

        public void Save(string path)
        {
            AtomicFile.WriteAllText(path, "{\n"
                + "  \"mode\": \"" + Mode + "\",\n"
                + "  \"port\": " + Port + ",\n"
                + "  \"server_url\": \"" + JsonUtil.Escape(ServerUrl) + "\",\n"
                + "  \"token\": \"" + JsonUtil.Escape(Token) + "\",\n"
                + "  \"tariff_mode\": \"" + TariffMode + "\",\n"
                + "  \"tariff_rspkwh\": " + N(TariffRate) + ",\n"
                + "  \"icms_rate\": " + N(IcmsRate) + ",\n"
                + "  \"budget_month\": " + N(BudgetMonth) + ",\n"
                + "  \"base_w\": " + N(BaseWatts) + ",\n"
                + "  \"idle_minutes\": " + IdleMinutes + ",\n"
                + "  \"checkpoint_seconds\": " + CheckpointSeconds + "\n}\n");
        }
    }

    // Para onde vão as leituras: o painel deste computador ou um servidor da rede.
    public interface IReadingSink : IDisposable
    {
        void Start();
        void SetLive(string liveJson, DateTimeOffset hourStart, int second, double totalWatts);
        void EnqueueHour(DateTimeOffset hourStart, string recordJson);
    }
}
