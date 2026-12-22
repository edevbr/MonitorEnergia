using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;

namespace MonitorEnergia
{
    public static class ServerClient
    {
        public static bool TryGet(string url, int timeoutMs, out string body)
        {
            body = null;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.UserAgent = "MonitorEnergia/2";
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    body = sr.ReadToEnd();
                    return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 300;
                }
            }
            catch
            {
                return false;
            }
        }

        public static bool TryPostJson(string url, string body, string token, int timeoutMs, out string response)
        {
            response = null;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "POST";
                req.ContentType = "application/json; charset=utf-8";
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.UserAgent = "MonitorEnergia/2";
                req.KeepAlive = true;
                if (!string.IsNullOrEmpty(token)) req.Headers["Authorization"] = "Bearer " + token;
                byte[] data = Encoding.UTF8.GetBytes(body ?? "");
                req.ContentLength = data.Length;
                using (var s = req.GetRequestStream()) s.Write(data, 0, data.Length);
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    response = sr.ReadToEnd();
                    return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 300;
                }
            }
            catch (WebException ex)
            {
                try
                {
                    if (ex.Response != null)
                    {
                        using (var r = (HttpWebResponse)ex.Response)
                        using (var sr = new StreamReader(r.GetResponseStream(), Encoding.UTF8))
                            response = sr.ReadToEnd();
                    }
                    else
                    {
                        response = ex.Message;
                    }
                }
                catch { response = ex.Message; }
                return false;
            }
            catch (Exception ex)
            {
                response = ex.Message;
                return false;
            }
        }
    }

    public sealed class ServerUploader : IReadingSink
    {
        private readonly string _serverUrl;
        private readonly string _token;
        private readonly string _pendingDir;
        private readonly Logger _logger;
        private readonly object _lock = new object();
        private string _liveJson;
        private bool _hasLive;
        private readonly AutoResetEvent _signal = new AutoResetEvent(false);
        private readonly ManualResetEvent _stop = new ManualResetEvent(false);
        private Thread _thread;
        private DateTime _lastFailUtc = DateTime.MinValue;
        private int _failCount;

        public ServerUploader(CollectorConfig cfg, string pendingDir, Logger logger)
        {
            _serverUrl = cfg.ServerUrl.TrimEnd('/');
            _token = cfg.Token;
            _pendingDir = pendingDir;
            _logger = logger;
        }

        public void Start()
        {
            Directory.CreateDirectory(_pendingDir);
            _thread = new Thread(Loop);
            _thread.IsBackground = true;
            _thread.Name = "MonitorEnergiaUploader";
            _thread.Start();
        }

        public void SetLive(string liveJson, DateTimeOffset hourStart, int second, double totalWatts)
        {
            lock (_lock)
            {
                _liveJson = liveJson;
                _hasLive = true;
            }
            _signal.Set();
        }

        public void EnqueueHour(DateTimeOffset hourStart, string recordJson)
        {
            Directory.CreateDirectory(_pendingDir);
            long epoch = ToUnixSeconds(hourStart);
            string name = "hour-" + epoch.ToString("D12", CultureInfo.InvariantCulture) + ".json";
            string path = Path.Combine(_pendingDir, name);
            AtomicFile.WriteAllText(path, recordJson);
            _signal.Set();
        }

        private int PendingCount()
        {
            try
            {
                if (!Directory.Exists(_pendingDir)) return 0;
                return Directory.GetFiles(_pendingDir, "*.json").Length;
            }
            catch { return 0; }
        }

        private static long ToUnixSeconds(DateTimeOffset dt)
        {
            return (long)(dt.UtcDateTime - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds;
        }

        private bool InBackoff()
        {
            if (_lastFailUtc == DateTime.MinValue) return false;
            double wait = Math.Min(30, 3 + _failCount * 3);
            return (DateTime.UtcNow - _lastFailUtc).TotalSeconds < wait;
        }

        private void MarkSuccess(bool live)
        {
            _lastFailUtc = DateTime.MinValue;
            _failCount = 0;
        }

        private void MarkFailure(bool live, string detail)
        {
            _lastFailUtc = DateTime.UtcNow;
            if (_failCount < 1000) _failCount++;
            _logger.Error("Envio ao servidor falhou (" + (live ? "ao vivo" : "horas") + "): " + detail);
        }

        private void Loop()
        {
            while (!_stop.WaitOne(0))
            {
                WaitHandle.WaitAny(new WaitHandle[] { _stop, _signal }, 1000);
                if (_stop.WaitOne(0)) break;
                if (InBackoff()) continue;
                if (PendingCount() > 0)
                {
                    FlushPending();
                }
                bool liveOk = false;
                string live;
                lock (_lock)
                {
                    live = _hasLive ? _liveJson : null;
                    _hasLive = false;
                }
                if (live != null)
                {
                    string body = "{\"kind\":\"live\",\"live\":" + live + "}";
                    string response;
                    if (ServerClient.TryPostJson(Endpoint("/api/ingest"), body, _token, 3000, out response))
                    {
                        MarkSuccess(true);
                        liveOk = true;
                    }
                    else
                    {
                        MarkFailure(true, response);
                    }
                }
                if (!liveOk && live != null)
                {
                    // Mantem o ultimo payload para nova tentativa sem ocupar o coletor.
                    lock (_lock)
                    {
                        if (!_hasLive)
                        {
                            _liveJson = live;
                            _hasLive = true;
                        }
                    }
                }
            }
        }

        private string Endpoint(string path)
        {
            return _serverUrl + path;
        }

        private void FlushPending()
        {
            string[] files;
            try { files = Directory.GetFiles(_pendingDir, "*.json"); }
            catch { return; }
            Array.Sort(files, StringComparer.Ordinal);
            int limit = 0;
            foreach (string file in files)
            {
                if (limit >= 8) break;
                if (InBackoff()) break;
                string content;
                try { content = File.ReadAllText(file, Encoding.UTF8).Trim(); }
                catch { continue; }
                if (content.Length == 0) { TryDelete(file); continue; }
                string records;
                if (content[0] == '[') records = content;
                else records = "[" + content + "]";
                string body = "{\"kind\":\"hours\",\"records\":" + records + "}";
                string response;
                if (ServerClient.TryPostJson(Endpoint("/api/ingest"), body, _token, 5000, out response))
                {
                    MarkSuccess(false);
                    TryDelete(file);
                    limit++;
                }
                else
                {
                    MarkFailure(false, response);
                    break;
                }
            }
        }

        private static void TryDelete(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }

        public void Dispose()
        {
            _stop.Set();
            _signal.Set();
            try { if (_thread != null) _thread.Join(3000); } catch { }
        }
    }
}
