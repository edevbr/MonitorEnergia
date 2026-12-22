using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("MonitorEnergia")]
[assembly: AssemblyProduct("MonitorEnergia")]
[assembly: AssemblyCompany("Comunidade MonitorEnergia")]
[assembly: AssemblyVersion(MonitorEnergia.Program.Version)]

namespace MonitorEnergia
{
    public sealed class MonitorService : ServiceBase
    {
        private readonly ManualResetEvent _stop = new ManualResetEvent(false);
        private Thread _thread;

        public MonitorService()
        {
            ServiceName = "MonitorEnergia";
            CanShutdown = true;
            AutoLog = false;
        }

        protected override void OnStart(string[] args)
        {
            _thread = new Thread(Work) { IsBackground = true, Name = "MonitorEnergiaColetor" };
            _thread.Start();
        }

        private void Work()
        {
            var paths = AppPaths.Resolve();
            paths.EnsureBase();
            var logger = new Logger(paths.ServiceLog);
            try
            {
                logger.Info("Servico iniciado, versao " + Program.Version + ".");
                CollectorEngine.Run(paths, CollectorConfig.Load(paths.Config), logger, _stop);
            }
            catch (Exception ex)
            {
                logger.Error("Falha fatal no coletor: " + ex);
                // Sai com erro para o Windows reiniciar o serviço, em vez de ficar "em execução" sem medir.
                Environment.Exit(1);
            }
        }

        protected override void OnStop()
        {
            _stop.Set();
            if (_thread != null) _thread.Join(10000);
        }

        protected override void OnShutdown()
        {
            OnStop();
        }
    }

    internal static class Program
    {
        public const string Version = "3.0.0";
        public const int ExitPartial = 3;

        [DllImport("kernel32.dll")]
        private static extern bool AttachConsole(int processId);

        // As bibliotecas vão dentro do executável, para ser um arquivo só.
        private static readonly Dictionary<string, Assembly> Libraries = new Dictionary<string, Assembly>();

        private static Assembly LoadEmbedded(object sender, ResolveEventArgs e)
        {
            string name = new AssemblyName(e.Name).Name;
            lock (Libraries)
            {
                Assembly found;
                if (Libraries.TryGetValue(name, out found)) return found;
                using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("lib/" + name + ".dll"))
                {
                    if (stream == null) return null;
                    var data = new byte[stream.Length];
                    for (int read = 0; read < data.Length; ) read += stream.Read(data, read, data.Length - read);
                    return Libraries[name] = Assembly.Load(data);
                }
            }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            AppDomain.CurrentDomain.AssemblyResolve += LoadEmbedded;
            CultureInfo.DefaultThreadCurrentCulture = CultureInfo.InvariantCulture;
            return Dispatch(args);
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int Dispatch(string[] args)
        {
            string command = args.Length > 0 ? args[0].TrimStart('-').ToLowerInvariant() : "";
            var paths = AppPaths.Resolve();
            if (command == "service") { ServiceBase.Run(new MonitorService()); return 0; }
            if (command == "agent") return SessionAgent.Run(paths, CollectorConfig.Load(paths.Config), new Logger(paths.AgentLog));
            if (command == "")
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new SetupForm(paths));
                return 0;
            }

            if (!Console.IsOutputRedirected) AttachConsole(-1);
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true });
            string resultFile = Option(args, "--resultado");
            try
            {
                switch (command)
                {
                    case "install": return InstallCommand(args, paths);
                    case "uninstall": return UninstallCommand(args, paths);
                    case "run": return RunCommand(paths);
                    case "open": OpenUrl(CollectorConfig.Load(paths.Config).PanelUrl); return 0;
                    case "status": return Status(paths);
                    case "diagnostico": return Diagnostics.Run(paths, args.Length > 1 ? args[1] : null);
                    case "version": Console.WriteLine(Version); return 0;
                }
                Console.WriteLine("MonitorEnergia " + Version + "\n\n"
                    + "Sem comando, abre a janela de instalação.\n\n"
                    + "  install [config.json] [--pawnio]   instala sem janela (administrador)\n"
                    + "  uninstall                          remove o programa e mantém as leituras\n"
                    + "  open                               abre o painel\n"
                    + "  status                             mostra se está medindo\n"
                    + "  diagnostico [arquivo]              lista os sensores deste PC e cria um perfil para contribuir\n"
                    + "  run                                mede em primeiro plano, para testes");
                return command == "help" || command == "?" ? 0 : 2;
            }
            catch (Exception ex)
            {
                Console.WriteLine("Erro: " + ex.Message);
                if (resultFile != null) File.WriteAllText(resultFile, ex.Message);
                return ex is PartialInstallException ? ExitPartial : 1;
            }
        }

        private static string Option(string[] args, string name)
        {
            int i = Array.IndexOf(args, name);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }

        private static int InstallCommand(string[] args, AppPaths paths)
        {
            string file = args.Length > 1 && !args[1].StartsWith("--", StringComparison.Ordinal) ? args[1] : null;
            if (file != null && !File.Exists(file)) throw new FileNotFoundException("Não achei o arquivo " + file);
            var cfg = CollectorConfig.Load(file ?? paths.Config);
            // O arquivo temporário da janela carrega o token do servidor.
            if (file != null && file.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase)) try { File.Delete(file); } catch { }
            Installer.Install(paths, cfg, Array.IndexOf(args, "--pawnio") >= 0, new Logger(paths.ServiceLog));
            Console.WriteLine("Instalado. Painel: " + cfg.PanelUrl);
            return 0;
        }

        private static int UninstallCommand(string[] args, AppPaths paths)
        {
            bool quiet = Array.IndexOf(args, "--silencioso") >= 0;
            // Chamado por "Aplicativos instalados", o Windows não eleva sozinho.
            if (!IsAdministrator())
            {
                using (var p = Process.Start(new ProcessStartInfo(Application.ExecutablePath, "uninstall") { UseShellExecute = true, Verb = "runas" })) { p.WaitForExit(); return p.ExitCode; }
            }
            Installer.Uninstall(new Logger(paths.ServiceLog));
            if (!quiet) Console.WriteLine("Removido. As leituras continuam em " + paths.RootDir);
            return 0;
        }

        private static int RunCommand(AppPaths paths)
        {
            var stop = new ManualResetEvent(false);
            double seconds;
            string limit = Environment.GetEnvironmentVariable("MONITORENERGIA_RUN_SECONDS");
            using (var timer = double.TryParse(limit, NumberStyles.Float, CultureInfo.InvariantCulture, out seconds) && seconds > 0
                ? new System.Threading.Timer(delegate { stop.Set(); }, null, (int)(seconds * 1000), Timeout.Infinite) : null)
            {
                CollectorEngine.Run(paths, CollectorConfig.Load(paths.Config), new Logger(paths.ServiceLog), stop);
            }
            return 0;
        }

        private static int Status(AppPaths paths)
        {
            var cfg = CollectorConfig.Load(paths.Config);
            string service;
            try { using (var sc = new ServiceController("MonitorEnergia")) service = sc.Status == ServiceControllerStatus.Running ? "medindo" : "parado"; }
            catch { service = "não instalado"; }
            Console.WriteLine("Serviço: " + service);
            Console.WriteLine("Modo: " + (cfg.IsLocal ? "neste computador" : "servidor " + cfg.ServerUrl));
            Console.WriteLine("Painel: " + cfg.PanelUrl);
            string body;
            bool ok = ServerClient.TryGet(cfg.PanelUrl.Replace("/energia", "/health"), 3000, out body);
            Console.WriteLine("Painel responde: " + (ok ? "sim" : "não"));
            if (!cfg.IsLocal && Directory.Exists(paths.PendingDir)) Console.WriteLine("Horas esperando envio: " + Directory.GetFiles(paths.PendingDir, "*.json").Length);
            return ok ? 0 : 1;
        }

        internal static bool IsAdministrator()
        {
            using (var identity = WindowsIdentity.GetCurrent()) return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }

        internal static void OpenUrl(string url)
        {
            if (Environment.GetEnvironmentVariable("MONITORENERGIA_NO_BROWSER") == "1") return;
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
    }
}
