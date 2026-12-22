using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Windows.Forms;

namespace MonitorEnergia
{
    // A janela que abre com dois cliques no executável. "Neste computador" já vem marcado.
    internal sealed class SetupForm : Form
    {
        private static readonly Color Ink = Color.FromArgb(14, 14, 12);
        private static readonly Color Muted = Color.FromArgb(95, 95, 87);
        private static readonly Color Accent = Color.FromArgb(194, 50, 8);
        private const int FieldLeft = 44, FieldWidth = 440;

        private readonly AppPaths _paths;
        private readonly RadioButton _local, _server;
        private readonly TextBox _url, _token, _tariff, _budget;
        private readonly CheckBox _celesc, _pawnIo;
        private readonly Label _status;
        private readonly Button _install;
        private readonly CollectorConfig _cfg;
        private int _y = 24;

        public SetupForm(AppPaths paths)
        {
            _paths = paths;
            _cfg = CollectorConfig.Load(paths.Config);
            bool installed = Installer.IsInstalled;

            SuspendLayout();
            Text = "MonitorEnergia";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font = new Font("Segoe UI", 9.75f);
            BackColor = Color.FromArgb(246, 246, 241);
            ForeColor = Ink;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;

            AddLabel("Veja quanto o seu PC gasta, segundo a segundo", 24, new Font("Segoe UI Semibold", 15f), Ink, 34);
            AddLabel("Onde o painel vai rodar?", 24, Font, Muted, 28);

            _local = AddRadio("Neste computador (recomendado)", "Não precisa de servidor. O painel abre no navegador e só gasta quando está aberto.");
            _server = AddRadio("Em um servidor da minha rede", "Este computador mede e envia. O painel fica em um servidor com Docker, visível para a casa toda.");
            _url = AddField("Endereço do servidor", _cfg.ServerUrl);
            _token = AddField("Token do servidor", _cfg.Token);
            _y += 10;

            AddLabel("Sua conta de luz (opcional, usado no painel deste computador)", 24, Font, Muted, 28);
            _tariff = AddField("Valor do kWh, em reais", _cfg.TariffRate > 0 ? _cfg.TariffRate.ToString("0.####", new CultureInfo("pt-BR")) : "");
            _celesc = AddCheck("Moro na área da Celesc: buscar a tarifa residencial sozinho", _cfg.TariffMode == "celesc");
            _budget = AddField("Teto de gasto do PC no mês", _cfg.BudgetMonth > 0 ? _cfg.BudgetMonth.ToString("0.##", new CultureInfo("pt-BR")) : "");
            _y += 6;

            _pawnIo = AddCheck("Instalar o PawnIO, driver aberto e assinado que lê o consumo do processador", !Installer.HasPawnIo);
            _pawnIo.Left = 24;
            if (Installer.HasPawnIo) { _pawnIo.Visible = false; _y -= 28; }

            _status = AddLabel("", 24, Font, Accent, 44);
            _status.AutoSize = false;
            _status.Size = new Size(FieldWidth + 20, 40);

            _install = AddButton(installed ? "Salvar e reiniciar" : "Instalar", 24, 150);
            _install.Click += delegate { StartInstall(); };
            AcceptButton = _install;
            if (installed)
            {
                AddButton("Abrir painel", 186, 130).Click += delegate { Program.OpenUrl(_cfg.PanelUrl); };
                AddButton("Desinstalar", 328, 130).Click += delegate { StartUninstall(); };
            }
            ClientSize = new Size(FieldWidth + 68, _y + 58);
            // Só depois de montar tudo: a escala vale para os controles que já existem.
            AutoScaleDimensions = new SizeF(96, 96);
            AutoScaleMode = AutoScaleMode.Dpi;
            ResumeLayout(false);
            PerformLayout();

            _local.Checked = _cfg.IsLocal;
            _server.Checked = !_cfg.IsLocal;
            EventHandler sync = delegate
            {
                _url.Enabled = _token.Enabled = _server.Checked;
                _celesc.Enabled = _budget.Enabled = _local.Checked;
                _tariff.Enabled = _local.Checked && !_celesc.Checked;
            };
            _local.CheckedChanged += sync;
            _celesc.CheckedChanged += sync;
            sync(null, null);
            ActiveControl = _install;
        }

        private Label AddLabel(string text, int left, Font font, Color color, int height)
        {
            var label = new Label { Text = text, Left = left, Top = _y, AutoSize = true, Font = font, ForeColor = color };
            Controls.Add(label);
            _y += height;
            return label;
        }

        private RadioButton AddRadio(string text, string detail)
        {
            var radio = new RadioButton { Text = text, Left = 24, Top = _y, Width = FieldWidth + 20, Height = 24, Font = new Font("Segoe UI Semibold", 10.5f) };
            Controls.Add(radio);
            _y += 25;
            var label = AddLabel(detail, FieldLeft, Font, Muted, 44);
            label.AutoSize = false;
            label.Size = new Size(FieldWidth, 38);
            label.Click += delegate { radio.Checked = true; };
            return radio;
        }

        private TextBox AddField(string caption, string value)
        {
            Controls.Add(new Label { Text = caption, Left = FieldLeft, Top = _y + 3, Width = 176, Height = 22 });
            var box = new TextBox { Text = value, Left = FieldLeft + 180, Top = _y, Width = FieldWidth - 180, AccessibleName = caption };
            Controls.Add(box);
            _y += 32;
            return box;
        }

        private CheckBox AddCheck(string text, bool value)
        {
            var check = new CheckBox { Text = text, Left = FieldLeft, Top = _y, Width = FieldWidth + 20, Height = 24, Checked = value };
            Controls.Add(check);
            _y += 28;
            return check;
        }

        private Button AddButton(string text, int left, int width)
        {
            var button = new Button { Text = text, Left = left, Top = _y, Width = width, Height = 34, UseVisualStyleBackColor = true };
            Controls.Add(button);
            return button;
        }

        private static bool TryMoney(string text, out double value)
        {
            value = 0;
            text = text.Replace("R$", "").Trim();
            if (text.Length == 0) return true;
            if (text.IndexOf(',') >= 0) text = text.Replace(".", "").Replace(',', '.');
            return double.TryParse(text, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out value) && value >= 0;
        }

        private void StartInstall()
        {
            double tariff, budget;
            if (!TryMoney(_tariff.Text, out tariff) || tariff > 10) { Fail("O valor do kWh precisa ser um número como 0,94.", _tariff); return; }
            if (!TryMoney(_budget.Text, out budget)) { Fail("O teto do mês precisa ser um número como 60.", _budget); return; }
            string url = _url.Text.Trim().TrimEnd('/');
            if (_server.Checked)
            {
                if (url.Length > 0 && url.IndexOf("://", StringComparison.Ordinal) < 0) url = "http://" + url;
                Uri uri;
                if (!Uri.TryCreate(url, UriKind.Absolute, out uri)) { Fail("Informe o endereço do servidor, como http://192.168.0.10:8787", _url); return; }
                if (_token.Text.Trim().Length == 0) { Fail("Informe o token que o servidor mostrou ao iniciar.", _token); return; }
            }
            _cfg.Mode = _local.Checked ? "local" : "server";
            _cfg.ServerUrl = url;
            _cfg.Token = _token.Text.Trim();
            _cfg.TariffMode = _celesc.Checked ? "celesc" : "fixa";
            _cfg.TariffRate = tariff;
            _cfg.BudgetMonth = budget;
            string file = Path.GetTempFileName();
            _cfg.Save(file);
            RunElevated("install \"" + file + "\"" + (_pawnIo.Checked && _pawnIo.Visible ? " --pawnio" : ""), delegate
            {
                Program.OpenUrl(_cfg.PanelUrl);
                Close();
            });
        }

        private void StartUninstall()
        {
            if (MessageBox.Show(this, "Remover o MonitorEnergia? As leituras já gravadas ficam no computador.", Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            RunElevated("uninstall --silencioso", Close);
        }

        private void Fail(string message, Control field)
        {
            _status.ForeColor = Accent;
            _status.Text = message;
            field.Focus();
        }

        private void RunElevated(string args, Action done)
        {
            string result = Path.GetTempFileName();
            Enabled = false;
            _status.ForeColor = Muted;
            _status.Text = "Trabalhando. O Windows vai pedir a sua confirmação.";
            var worker = new BackgroundWorker();
            worker.DoWork += delegate(object sender, DoWorkEventArgs e)
            {
                using (var p = Process.Start(new ProcessStartInfo(Application.ExecutablePath, args + " --resultado \"" + result + "\"") { UseShellExecute = true, Verb = "runas" }))
                {
                    p.WaitForExit();
                    e.Result = p.ExitCode;
                }
            };
            worker.RunWorkerCompleted += delegate(object sender, RunWorkerCompletedEventArgs e)
            {
                Enabled = true;
                string message = File.Exists(result) ? File.ReadAllText(result) : "";
                try { File.Delete(result); } catch { }
                if (e.Error != null) { Fail(e.Error is Win32Exception ? "A confirmação do Windows foi recusada. Nada foi alterado." : e.Error.Message, _install); return; }
                if ((int)e.Result == 0) { done(); return; }
                if ((int)e.Result == Program.ExitPartial)
                {
                    MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    done();
                    return;
                }
                Fail(message.Length > 0 ? message : "Não consegui concluir. Tente de novo.", _install);
            };
            worker.RunWorkerAsync();
        }
    }
}
