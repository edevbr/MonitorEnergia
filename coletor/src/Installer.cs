using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace MonitorEnergia
{
    internal static class Installer
    {
        private const string ServiceName = "MonitorEnergia";
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunValue = "MonitorEnergiaAgent";
        private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\MonitorEnergia";
        private const string PawnIoKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO";
        private const string PawnIoUrl = "https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe";
        private const string PawnIoSha256 = "1f519a22e47187f70a1379a48ca604981c4fcf694f4e65b734aaa74a9fba3032";

        public static bool IsInstalled
        {
            get { return File.Exists(AppPaths.InstalledExe); }
        }

        public static bool HasPawnIo
        {
            get
            {
                using (var hive = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
                using (var key = hive.OpenSubKey(PawnIoKey)) return key != null;
            }
        }

        public static void Install(AppPaths paths, CollectorConfig cfg, bool withPawnIo, Logger logger)
        {
            if (!Program.IsAdministrator()) throw new InvalidOperationException("A instalação precisa ser confirmada como administrador.");
            if (!cfg.IsLocal)
            {
                Uri server;
                if (!Uri.TryCreate(cfg.ServerUrl, UriKind.Absolute, out server) || (server.Scheme != "http" && server.Scheme != "https"))
                    throw new InvalidOperationException("Informe o endereço do servidor, por exemplo http://192.168.0.10:8787");
            }
            string pawnError = null;
            if (withPawnIo && !HasPawnIo)
            {
                try { InstallPawnIo(); }
                catch (Exception ex) { pawnError = ex.Message; logger.Error("PawnIO nao instalado: " + ex.Message); }
            }

            StopRunning();
            Directory.CreateDirectory(AppPaths.InstallDir);
            string self = Process.GetCurrentProcess().MainModule.FileName;
            if (!string.Equals(self, AppPaths.InstalledExe, StringComparison.OrdinalIgnoreCase)) CopyWithRetry(self, AppPaths.InstalledExe);

            paths.EnsureBase();
            // O agente roda na conta de cada pessoa e só precisa gravar o estado da sessão.
            Grant(paths.RunDir);
            Grant(paths.LogsDir);
            cfg.Save(paths.Config);

            string command = "\"" + AppPaths.InstalledExe + "\"";
            string scArgs = ServiceName + " binPath= \"\\\"" + AppPaths.InstalledExe + "\\\" service\" start= auto";
            if (Run("sc.exe", "query " + ServiceName) == 0) Check(Run("sc.exe", "config " + scArgs), "atualizar o serviço");
            else Check(Run("sc.exe", "create " + scArgs + " DisplayName= \"MonitorEnergia\""), "criar o serviço");
            Run("sc.exe", "description " + ServiceName + " \"Mede o consumo de energia do computador.\"");
            Run("sc.exe", "failure " + ServiceName + " reset= 86400 actions= restart/5000/restart/10000/restart/30000");

            using (var key = Registry.LocalMachine.CreateSubKey(RunKey)) key.SetValue(RunValue, command + " agent");
            using (var key = Registry.LocalMachine.CreateSubKey(UninstallKey))
            {
                key.SetValue("DisplayName", "MonitorEnergia");
                key.SetValue("DisplayVersion", Program.Version);
                key.SetValue("Publisher", "Comunidade MonitorEnergia");
                key.SetValue("DisplayIcon", AppPaths.InstalledExe);
                key.SetValue("UninstallString", command + " uninstall");
                key.SetValue("ModifyPath", command);
                key.SetValue("NoRepair", 1);
            }
            File.WriteAllText(ShortcutPath, "[InternetShortcut]\r\nURL=" + cfg.PanelUrl + "\r\nIconFile=" + AppPaths.InstalledExe + "\r\nIconIndex=0\r\n", Encoding.Default);
            RemoveVersion2(paths);

            using (var sc = new ServiceController(ServiceName))
            {
                sc.Start();
                sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(20));
            }
            StartAgent();
            logger.Info("Versao " + Program.Version + " instalada, modo " + cfg.Mode + ".");
            if (pawnError != null) throw new PartialInstallException("Instalado, mas o driver PawnIO não pôde ser instalado (" + pawnError + "). O consumo do processador vai aparecer como sem leitura.");
        }

        public static void Uninstall(Logger logger)
        {
            if (!Program.IsAdministrator()) throw new InvalidOperationException("A remoção precisa ser confirmada como administrador.");
            StopRunning();
            Run("sc.exe", "delete " + ServiceName);
            using (var key = Registry.LocalMachine.OpenSubKey(RunKey, true)) if (key != null) key.DeleteValue(RunValue, false);
            Registry.LocalMachine.DeleteSubKeyTree(UninstallKey, false);
            if (File.Exists(ShortcutPath)) File.Delete(ShortcutPath);
            logger.Info("Removido. As leituras foram mantidas.");
            // Um executável não apaga a si mesmo enquanto roda.
            Process.Start(new ProcessStartInfo("cmd.exe", "/c ping -n 3 127.0.0.1 >nul & rd /s /q \"" + AppPaths.InstallDir + "\"") { CreateNoWindow = true, UseShellExecute = false });
        }

        private static string ShortcutPath
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "MonitorEnergia.url"); }
        }

        private static void InstallPawnIo()
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            // Pasta nova e só de administrador: ninguém troca o arquivo entre a conferência e a execução.
            string dir = Path.Combine(AppPaths.InstallDir, "pawnio");
            Directory.CreateDirectory(dir);
            string file = Path.Combine(dir, "PawnIO_setup.exe");
            try
            {
                using (var web = new WebClient()) web.DownloadFile(PawnIoUrl, file);
                string hash;
                using (var sha = SHA256.Create())
                using (var stream = File.OpenRead(file)) hash = BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
                if (hash != PawnIoSha256) throw new InvalidDataException("arquivo baixado não confere");
                int code = Run(file, "-install -silent");
                if (code != 0 && code != 3010) throw new InvalidOperationException("instalador do PawnIO devolveu " + code);
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        private static void RemoveVersion2(AppPaths paths)
        {
            Run("schtasks.exe", "/Delete /TN MonitorEnergia /F");
            using (var key = Registry.CurrentUser.OpenSubKey(RunKey, true)) if (key != null) key.DeleteValue(RunValue, false);
            string oldApp = Path.Combine(paths.RootDir, "app");
            try { if (Directory.Exists(oldApp)) Directory.Delete(oldApp, true); } catch { }
            string oldCommand = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\WindowsApps\MonitorEnergia.cmd");
            try { if (File.Exists(oldCommand)) File.Delete(oldCommand); } catch { }
        }

        private static void StopRunning()
        {
            try
            {
                using (var sc = new ServiceController(ServiceName))
                {
                    if (sc.Status != ServiceControllerStatus.Stopped)
                    {
                        sc.Stop();
                        sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(20));
                    }
                }
            }
            catch (InvalidOperationException) { /* ainda não instalado */ }
            int self = Process.GetCurrentProcess().Id;
            foreach (var p in Process.GetProcessesByName("MonitorEnergia"))
            {
                try
                {
                    string file = p.MainModule.FileName;
                    bool ours = file.StartsWith(AppPaths.InstallDir, StringComparison.OrdinalIgnoreCase)
                        || file.IndexOf(@"\ProgramData\MonitorEnergia\", StringComparison.OrdinalIgnoreCase) >= 0;
                    if (p.Id != self && p.MainWindowHandle == IntPtr.Zero && ours) { p.Kill(); p.WaitForExit(5000); }
                }
                catch { }
                finally { p.Dispose(); }
            }
        }

        private static void CopyWithRetry(string from, string to)
        {
            for (int i = 0; ; i++)
            {
                try { File.Copy(from, to, true); return; }
                catch (IOException) { if (i >= 20) throw; Thread.Sleep(250); }
            }
        }

        // O Explorador já roda sem elevação; abrir por ele evita um agente com privilégio de administrador.
        private static void StartAgent()
        {
            string link = Path.Combine(AppPaths.InstallDir, "agente.cmd");
            File.WriteAllText(link, "@start \"\" \"%~dp0MonitorEnergia.exe\" agent\r\n", Encoding.ASCII);
            try { Process.Start(new ProcessStartInfo("explorer.exe", "\"" + link + "\"") { UseShellExecute = false }); }
            catch { /* o agente começa no próximo logon */ }
        }

        private static void Grant(string dir)
        {
            var info = new DirectoryInfo(dir);
            var acl = info.GetAccessControl();
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null), FileSystemRights.Modify,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            info.SetAccessControl(acl);
        }

        private static void Check(int code, string what)
        {
            if (code != 0) throw new InvalidOperationException("Não consegui " + what + " (código " + code + ").");
        }

        private static int Run(string file, string args)
        {
            using (var p = Process.Start(new ProcessStartInfo(file, args) { UseShellExecute = false, CreateNoWindow = true }))
            {
                p.WaitForExit();
                return p.ExitCode;
            }
        }
    }

    internal sealed class PartialInstallException : Exception
    {
        public PartialInstallException(string message) : base(message) { }
    }
}
