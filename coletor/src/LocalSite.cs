using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Text;
using System.Threading;

namespace MonitorEnergia
{
    // O painel sem servidor. Só entrega arquivos embutidos e leituras cruas: as contas são feitas no navegador,
    // então com a página fechada isto não gasta nada. Escuta apenas em localhost.
    public sealed class LocalSite : IReadingSink
    {
        private const string CelescUrl = "https://www.celesc.com.br/tarifas-de-energia";
        private const string AneelUrl = "https://dadosabertos.aneel.gov.br/dataset/7f43a020-6dc5-44b8-80b4-d97eaa94436c/resource/0591b8f6-fe54-437b-b72b-1aa2efd46e42/download/bandeira-tarifaria-acionamento.csv";
        private const int ProcessDays = 8;

        private readonly CollectorConfig _cfg;
        private readonly string _hoursFile, _celescFile, _aneelFile;
        private readonly Logger _logger;
        private readonly string _pcJson;
        private readonly double _baseWatts;
        private readonly object _lock = new object();
        private readonly List<HttpListenerResponse> _clients = new List<HttpListenerResponse>();
        private readonly List<string> _points = new List<string>(3600);
        private HttpListener _listener;
        private Timer _tariffTimer;
        private string _live;
        private string _pointsHour;
        private int _broadcasting;

        public LocalSite(CollectorConfig cfg, AppPaths paths, Logger logger, PcProfile profile, double baseWatts)
        {
            _cfg = cfg;
            _logger = logger;
            _baseWatts = baseWatts;
            _hoursFile = Path.Combine(paths.DataDir, "hours.jsonl");
            _celescFile = Path.Combine(paths.DataDir, "celesc.html");
            _aneelFile = Path.Combine(paths.DataDir, "aneel.csv");
            _pcJson = "{\"perfil\":\"" + JsonUtil.Escape(profile.Id) + "\",\"nome\":\"" + JsonUtil.Escape(profile.Name) + "\"}";
        }

        public void Start()
        {
            _listener = new HttpListener { IgnoreWriteExceptions = true };
            _listener.Prefixes.Add("http://localhost:" + _cfg.Port + "/");
            if (Program.IsAdministrator()) _listener.Prefixes.Add("http://127.0.0.1:" + _cfg.Port + "/");
            _listener.Start();
            _listener.BeginGetContext(OnRequest, null);
            _logger.Info("Painel em " + _cfg.PanelUrl);
            if (_cfg.TariffMode == "celesc") _tariffTimer = new Timer(delegate { RefreshTariff(); }, null, 2000, Timeout.Infinite);
        }

        public void SetLive(string liveJson, DateTimeOffset hourStart, int second, double totalWatts)
        {
            string hour = HourBucket.FormatHour(hourStart);
            string watts = totalWatts.ToString("0.#", CultureInfo.InvariantCulture);
            lock (_lock)
            {
                _live = liveJson;
                if (_pointsHour != hour) { _points.Clear(); _pointsHour = hour; }
                if (_points.Count < 3600) _points.Add("[" + second + "," + watts + "]");
                if (_clients.Count == 0) return;
            }
            // Um navegador lento não pode atrasar a leitura do próximo segundo.
            if (Interlocked.Exchange(ref _broadcasting, 1) == 1) return;
            string message = "data: {\"live\":" + liveJson + ",\"hour_point\":{\"hour_start\":\"" + hour + "\",\"s\":" + second + ",\"w\":" + watts + "}}\n\n";
            ThreadPool.QueueUserWorkItem(delegate { Broadcast(Encoding.UTF8.GetBytes(message)); });
        }

        private void Broadcast(byte[] data)
        {
            try
            {
                HttpListenerResponse[] targets;
                lock (_lock) targets = _clients.ToArray();
                foreach (var client in targets)
                {
                    try
                    {
                        client.OutputStream.Write(data, 0, data.Length);
                        client.OutputStream.Flush();
                    }
                    catch
                    {
                        lock (_lock) _clients.Remove(client);
                        try { client.Abort(); } catch { }
                    }
                }
            }
            finally { Interlocked.Exchange(ref _broadcasting, 0); }
        }

        public void EnqueueHour(DateTimeOffset hourStart, string recordJson)
        {
            lock (_hoursFile)
            {
                using (var file = new FileStream(_hoursFile, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Read))
                {
                    byte[] data = Encoding.UTF8.GetBytes(recordJson + "\n");
                    // Se a escrita anterior foi cortada, começa em linha nova para não estragar também esta hora.
                    if (file.Length > 0)
                    {
                        file.Seek(-1, SeekOrigin.End);
                        if (file.ReadByte() != '\n') file.WriteByte((byte)'\n');
                    }
                    file.Write(data, 0, data.Length);
                    file.Flush(true);
                }
            }
        }

        private void OnRequest(IAsyncResult ar)
        {
            var listener = _listener;
            if (listener == null || !listener.IsListening) return;
            HttpListenerContext ctx = null;
            try { ctx = listener.EndGetContext(ar); }
            catch { }
            try { listener.BeginGetContext(OnRequest, null); }
            catch { return; }
            if (ctx == null) return;
            try { Handle(ctx); }
            catch (Exception ex)
            {
                _logger.Error("Falha ao responder " + ctx.Request.Url.AbsolutePath + ": " + ex.Message);
                try { ctx.Response.Abort(); } catch { }
            }
        }

        private void Handle(HttpListenerContext ctx)
        {
            // O http.sys escuta em todas as placas e só confere o cabeçalho Host, que pode ser forjado.
            if (!ctx.Request.IsLocal) { ctx.Response.Abort(); return; }
            string path = ctx.Request.Url.AbsolutePath;
            ctx.Response.Headers["Cache-Control"] = "no-store";
            ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
            ctx.Response.Headers["X-Frame-Options"] = "DENY";
            if (ctx.Request.HttpMethod != "GET") { Text(ctx, 405, "text/plain", "metodo nao permitido"); return; }
            if (path == "/") { ctx.Response.Redirect("/energia"); ctx.Response.Close(); return; }
            if (path == "/energia") { Text(ctx, 200, "text/html", Asset("turno.html").Replace("__INITIAL_DATA__", "{\"mode\":\"local\"}")); return; }
            if (path == "/health") { Text(ctx, 200, "application/json", "{\"status\":\"ok\",\"version\":\"" + Program.Version + "\",\"mode\":\"local\"}"); return; }
            if (path == "/api/raw") { Text(ctx, 200, "application/json", Raw()); return; }
            if (path == "/api/live") { Subscribe(ctx); return; }
            string script = path.EndsWith(".js", StringComparison.Ordinal) || path.EndsWith(".mjs", StringComparison.Ordinal) ? Asset(path.Substring(1)) : null;
            if (script == null) { Text(ctx, 404, "text/plain", "nao encontrado"); return; }
            Text(ctx, 200, "text/javascript", script);
        }

        private static string Asset(string name)
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("painel/" + name))
            {
                if (stream == null) return null;
                using (var reader = new StreamReader(stream, Encoding.UTF8)) return reader.ReadToEnd();
            }
        }

        private static void Text(HttpListenerContext ctx, int status, string type, string body)
        {
            byte[] data = Encoding.UTF8.GetBytes(body);
            var r = ctx.Response;
            r.StatusCode = status;
            r.ContentType = type + "; charset=utf-8";
            string accept = ctx.Request.Headers["Accept-Encoding"];
            if (data.Length > 2048 && accept != null && accept.Contains("gzip"))
            {
                using (var memory = new MemoryStream())
                {
                    using (var gzip = new GZipStream(memory, CompressionLevel.Fastest)) gzip.Write(data, 0, data.Length);
                    data = memory.ToArray();
                }
                r.Headers["Content-Encoding"] = "gzip";
            }
            r.ContentLength64 = data.Length;
            r.OutputStream.Write(data, 0, data.Length);
            r.Close();
        }

        private void Subscribe(HttpListenerContext ctx)
        {
            var r = ctx.Response;
            r.ContentType = "text/event-stream; charset=utf-8";
            r.SendChunked = true;
            byte[] hello = Encoding.UTF8.GetBytes("retry: 2000\n\n");
            r.OutputStream.Write(hello, 0, hello.Length);
            r.OutputStream.Flush();
            lock (_lock) _clients.Add(r);
        }

        private string Raw()
        {
            var sb = new StringBuilder(64 * 1024);
            var inv = CultureInfo.InvariantCulture;
            sb.Append("{\"pc\":").Append(_pcJson);
            sb.Append(",\"config\":{\"base_w\":").Append(_baseWatts.ToString("0.##", inv));
            sb.Append(",\"budget_month\":").Append(_cfg.BudgetMonth.ToString("0.##", inv));
            sb.Append(",\"tariff_mode\":\"").Append(_cfg.TariffMode).Append("\"");
            sb.Append(",\"tariff_rspkwh\":").Append(_cfg.TariffRate.ToString("0.######", inv));
            sb.Append(",\"icms_rate\":").Append(_cfg.IcmsRate.ToString("0.##", inv)).Append("}");

            sb.Append(",\"hours\":[");
            string first = null;
            // Os programas só entram nos últimos dias; no resto do histórico seriam peso morto.
            string recent = DateTime.Now.AddDays(-ProcessDays).ToString("yyyy-MM-dd", inv);
            lock (_hoursFile)
            {
                if (File.Exists(_hoursFile))
                {
                    foreach (string line in File.ReadLines(_hoursFile, Encoding.UTF8))
                    {
                        // Um desligamento no meio da escrita pode deixar uma linha pela metade.
                        if (line.Length < 2 || line[0] != '{' || line[line.Length - 1] != '}') continue;
                        string hour = JsonUtil.GetString(line, "hour_start");
                        if (hour == null) continue;
                        if (first != null) sb.Append(',');
                        else first = hour;
                        sb.Append(string.CompareOrdinal(hour, recent) < 0 ? WithoutProcesses(line) : line);
                    }
                }
            }
            sb.Append("]");

            lock (_lock)
            {
                sb.Append(",\"live\":").Append(_live ?? "null");
                if (first == null) first = _pointsHour;
                sb.Append(",\"hour_series\":{\"hour_start\":").Append(_pointsHour == null ? "null" : "\"" + _pointsHour + "\"");
                sb.Append(",\"points\":[").Append(string.Join(",", _points.ToArray())).Append("]}");
            }
            sb.Append(",\"started_at\":").Append(first == null ? "null" : "\"" + first + "\"");
            sb.Append(",\"tariff_source\":");
            if (_cfg.TariffMode == "celesc" && File.Exists(_celescFile) && File.Exists(_aneelFile))
                sb.Append("{\"html\":\"").Append(JsonUtil.Escape(File.ReadAllText(_celescFile, Encoding.UTF8)))
                    .Append("\",\"csv\":\"").Append(JsonUtil.Escape(File.ReadAllText(_aneelFile, Encoding.UTF8))).Append("\"}");
            else sb.Append("null");
            return sb.Append("}").ToString();
        }

        public static string WithoutProcesses(string line)
        {
            int start = line.IndexOf(",\"processes\":[", StringComparison.Ordinal);
            if (start < 0) return line;
            // Nome de programa pode ter colchete, então o fim é procurado de trás para a frente.
            int end = line.LastIndexOf("],\"saved_at\"", StringComparison.Ordinal);
            return end < start ? line : line.Remove(start, end - start + 1);
        }

        private void RefreshTariff()
        {
            int nextMinutes = 6 * 60;
            try
            {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                using (var web = new WebClient { Encoding = Encoding.UTF8 })
                {
                    web.Headers["User-Agent"] = "Mozilla/5.0 MonitorEnergia/" + Program.Version;
                    string html = web.DownloadString(CelescUrl);
                    web.Headers["User-Agent"] = "Mozilla/5.0 MonitorEnergia/" + Program.Version;
                    string csv = web.DownloadString(AneelUrl);
                    AtomicFile.WriteAllText(_celescFile, html);
                    AtomicFile.WriteAllText(_aneelFile, csv);
                }
            }
            catch (Exception ex)
            {
                nextMinutes = 15;
                _logger.Error("Tarifa da Celesc nao atualizada, segue a ultima conhecida: " + ex.Message);
            }
            try { _tariffTimer.Change(nextMinutes * 60000, Timeout.Infinite); } catch (ObjectDisposedException) { }
        }

        public void Dispose()
        {
            if (_tariffTimer != null) _tariffTimer.Dispose();
            var listener = _listener;
            _listener = null;
            lock (_lock)
            {
                foreach (var c in _clients) try { c.Abort(); } catch { }
                _clients.Clear();
            }
            if (listener != null) try { listener.Close(); } catch { }
        }
    }
}
