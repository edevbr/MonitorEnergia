using System;
using System.Globalization;
using System.IO;
using System.Text;

namespace MonitorEnergia
{
    public sealed class Logger
    {
        private readonly string _path;
        private readonly object _lock = new object();
        private DateTime _lastError;
        private int _suppressed;

        public Logger(string path)
        {
            _path = path;
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                if (File.Exists(path) && new FileInfo(path).Length > 2 * 1024 * 1024)
                {
                    string old = path + ".1";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(path, old);
                }
            }
            catch { }
        }

        public void Info(string message)
        {
            Write("INFO", message);
        }

        public void Error(string message)
        {
            lock (_lock)
            {
                var now = DateTime.Now;
                if ((now - _lastError).TotalSeconds < 20)
                {
                    _suppressed++;
                    return;
                }
                if (_suppressed > 0)
                {
                    Write("ERRO", _suppressed + " erros iguais omitidos");
                    _suppressed = 0;
                }
                _lastError = now;
                Write("ERRO", message);
            }
        }

        private void Write(string level, string message)
        {
            try
            {
                lock (_lock)
                {
                    string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) + " [" + level + "] " + message + Environment.NewLine;
                    File.AppendAllText(_path, line, new UTF8Encoding(false));
                }
            }
            catch { }
        }
    }
}
