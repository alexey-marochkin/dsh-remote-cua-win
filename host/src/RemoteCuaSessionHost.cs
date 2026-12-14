using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace DevosRemoteCuaSessionHost
{
    internal static class Program
    {
        private const string DefaultPipePrefix = "devos-remote-cua";
        private const string HostVersion = "0.1.0";

        private static readonly DateTime StartedAtUtc = DateTime.UtcNow;
        private static int ActiveMcpConnections = 0;
        private static readonly ConcurrentDictionary<string, Stream> McpStdinMap = new ConcurrentDictionary<string, Stream>(StringComparer.Ordinal);
        private static readonly ConcurrentDictionary<string, SemaphoreSlim> McpStdinLocks = new ConcurrentDictionary<string, SemaphoreSlim>(StringComparer.Ordinal);
        private static string BaseDir;
        private static string NodeExePath;
        private static string DshBinJsPath;
        private static string DshHomeDir;
        private static string WorkspaceDir;
        private static string HelperExePath;
        private static string ActivePipeName;

        [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool WTSQuerySessionInformationW(IntPtr hServer, int sessionId, int wtsInfoClass, out IntPtr ppBuffer, out int pBytesReturned);

        [DllImport("wtsapi32.dll")]
        private static extern void WTSFreeMemory(IntPtr pMemory);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool CloseDesktop(IntPtr hDesktop);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool GetUserObjectInformationW(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);

        private static string SanitizePipePrefix(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return DefaultPipePrefix;
            StringBuilder sb = new StringBuilder(raw.Length);
            foreach (char ch in raw.Trim())
            {
                if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_')
                {
                    sb.Append(ch);
                }
            }
            return sb.Length > 0 ? sb.ToString() : DefaultPipePrefix;
        }

        private static int Main(string[] args)
        {
            int sessionId;
            using (Process me = Process.GetCurrentProcess())
            {
                sessionId = me.SessionId;
            }
            if (sessionId <= 0)
            {
                Console.Error.WriteLine("RemoteCuaSessionHost must run inside an interactive user session (SessionId > 0).");
                return 2;
            }

            BaseDir = args.Length > 0 && !string.IsNullOrWhiteSpace(args[0])
                ? Path.GetFullPath(args[0])
                : Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));

            string rawPrefix = args.Length > 1 && !string.IsNullOrWhiteSpace(args[1])
                ? args[1]
                : Environment.GetEnvironmentVariable("REMOTE_CUA_PIPE_PREFIX");
            string pipePrefix = SanitizePipePrefix(rawPrefix);

            NodeExePath = Path.Combine(BaseDir, "runtime", "node", "node.exe");
            DshBinJsPath = Path.Combine(BaseDir, "runtime", "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
            DshHomeDir = Path.Combine(BaseDir, "dsh-home");
            WorkspaceDir = Path.Combine(DshHomeDir, "cua-mcp", "workspace");
            HelperExePath = Path.Combine(BaseDir, "helper", "remote-cua-helper.exe");

            Directory.CreateDirectory(WorkspaceDir);

            WindowsIdentity identity = WindowsIdentity.GetCurrent();
            SecurityIdentifier userSid = identity.User;
            if (userSid == null)
            {
                Console.Error.WriteLine("User SID is unavailable.");
                return 3;
            }

            string sidStr = userSid.Value;
            string mutexName = @"Local\DevosRemoteCuaHost-" + pipePrefix + "-" + sidStr;
            ActivePipeName = pipePrefix + "-" + sidStr;

            bool createdNew;
            using (Mutex singleInstance = new Mutex(true, mutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // Экземпляр хоста для данного пользователя и префикса уже запущен в этом сеансе
                    return 0;
                }

                PipeSecurity pipeSecurity = BuildStrictOwnerPipeSecurity(userSid);
                CancellationTokenSource cts = new CancellationTokenSource();

                while (!cts.IsCancellationRequested)
                {
                    NamedPipeServerStream server = null;
                    try
                    {
                        server = new NamedPipeServerStream(
                            ActivePipeName,
                            PipeDirection.InOut,
                            NamedPipeServerStream.MaxAllowedServerInstances,
                            PipeTransmissionMode.Byte,
                            PipeOptions.Asynchronous,
                            65536,
                            65536,
                            pipeSecurity);

                        server.WaitForConnection();
                        NamedPipeServerStream accepted = server;
                        server = null;
                        Task.Run(() => HandleClientAsync(accepted, sessionId));
                    }
                    catch (Exception)
                    {
                        if (server != null)
                        {
                            try { server.Dispose(); } catch { }
                        }
                        Thread.Sleep(200);
                    }
                }
            }
            return 0;
        }

        private static PipeSecurity BuildStrictOwnerPipeSecurity(SecurityIdentifier ownerSid)
        {
            PipeSecurity ps = new PipeSecurity();
            ps.SetOwner(ownerSid);
            ps.SetAccessRuleProtection(true, false);
            ps.AddAccessRule(new PipeAccessRule(ownerSid, PipeAccessRights.FullControl, AccessControlType.Allow));
            WindowsIdentity wi = WindowsIdentity.GetCurrent();
            if (wi.Owner != null && !wi.Owner.Equals(ownerSid))
            {
                ps.AddAccessRule(new PipeAccessRule(wi.Owner, PipeAccessRights.FullControl, AccessControlType.Allow));
            }
            return ps;
        }

        private static string ReadFirstLineUtf8(Stream stream)
        {
            MemoryStream ms = new MemoryStream();
            int b;
            while ((b = stream.ReadByte()) != -1)
            {
                if (b == '\n') break;
                if (b != '\r') ms.WriteByte((byte)b);
                if (ms.Length > 8192) throw new InvalidDataException("Handshake line too long.");
            }
            if (b == -1 && ms.Length == 0) return null;
            return Encoding.UTF8.GetString(ms.ToArray());
        }

        private static void WriteLineUtf8(Stream stream, string line)
        {
            byte[] data = Encoding.UTF8.GetBytes(line + "\n");
            stream.Write(data, 0, data.Length);
            stream.Flush();
        }

        private static string GetWtsStateName(int sessionId, out bool desktopLocked)
        {
            desktopLocked = true;
            IntPtr buf = IntPtr.Zero;
            int bytes = 0;
            int state = -1;
            if (WTSQuerySessionInformationW(IntPtr.Zero, sessionId, 8, out buf, out bytes))
            {
                try
                {
                    if (bytes >= 4 && buf != IntPtr.Zero) state = Marshal.ReadInt32(buf);
                }
                finally
                {
                    if (buf != IntPtr.Zero) WTSFreeMemory(buf);
                }
            }
            if (state == 4)
            {
                desktopLocked = false;
                return "WTSDisconnected";
            }
            if (state == 0)
            {
                IntPtr desk = OpenInputDesktop(0, false, 0x0001);
                if (desk != IntPtr.Zero)
                {
                    try
                    {
                        StringBuilder sb = new StringBuilder(128);
                        int needed;
                        if (GetUserObjectInformationW(desk, 2, sb, sb.Capacity * 2, out needed) &&
                            string.Equals(sb.ToString(), "Default", StringComparison.OrdinalIgnoreCase))
                        {
                            desktopLocked = false;
                        }
                    }
                    finally
                    {
                        CloseDesktop(desk);
                    }
                }
                return "WTSActive";
            }
            return "WTSState_" + state;
        }

        private static string EscapeJson(string s)
        {
            if (s == null) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
        }

        private static string ExtractJsonStringField(string json, string field)
        {
            string marker = "\"" + field + "\"";
            int idx = json.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
            if (idx < 0) return null;
            int colon = json.IndexOf(':', idx + marker.Length);
            if (colon < 0) return null;
            int q1 = json.IndexOf('"', colon + 1);
            if (q1 < 0) return null;
            int q2 = json.IndexOf('"', q1 + 1);
            if (q2 < 0) return null;
            return json.Substring(q1 + 1, q2 - q1 - 1);
        }

        private static async Task HandleClientAsync(NamedPipeServerStream pipe, int sessionId)
        {
            using (pipe)
            {
                string cmd = ReadFirstLineUtf8(pipe);
                if (string.IsNullOrWhiteSpace(cmd)) return;

                if (cmd.IndexOf("\"status\"", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    bool locked;
                    string wtsState = GetWtsStateName(sessionId, out locked);
                    long uptime = (long)(DateTime.UtcNow - StartedAtUtc).TotalSeconds;
                    int active = Interlocked.CompareExchange(ref ActiveMcpConnections, 0, 0);
                    string json = string.Format(
                        CultureInfoInvariant(),
                        "{{\"ok\":true,\"version\":\"{0}\",\"host\":\"{1}\",\"pipeName\":\"{2}\",\"sessionId\":{3},\"wtsState\":\"{4}\",\"sessionLocked\":{5},\"uptimeSec\":{6},\"activeMcpConnections\":{7},\"nodeExists\":{8},\"dshExists\":{9},\"helperExists\":{10},\"permissionMode\":\"workspace-write\",\"consentMode\":\"elicit\"}}",
                        EscapeJson(HostVersion),
                        EscapeJson(Environment.MachineName),
                        EscapeJson(ActivePipeName),
                        sessionId,
                        EscapeJson(wtsState),
                        locked ? "true" : "false",
                        uptime,
                        active,
                        File.Exists(NodeExePath) ? "true" : "false",
                        File.Exists(DshBinJsPath) ? "true" : "false",
                        File.Exists(HelperExePath) ? "true" : "false");
                    WriteLineUtf8(pipe, json);
                    return;
                }

                if (cmd.IndexOf("\"mcp-stdin\"", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    string targetConnId = ExtractJsonStringField(cmd, "connId");
                    Stream targetStdin = null;
                    SemaphoreSlim targetGate = null;
                    for (int wait = 0; wait < 50 && targetConnId != null; wait++)
                    {
                        if (McpStdinMap.TryGetValue(targetConnId, out targetStdin) &&
                            McpStdinLocks.TryGetValue(targetConnId, out targetGate))
                        {
                            break;
                        }
                        await Task.Delay(100);
                    }
                    if (targetStdin == null || targetGate == null)
                    {
                        WriteLineUtf8(pipe, "{\"ok\":false,\"error\":\"Unknown connId\"}");
                        return;
                    }
                    WriteLineUtf8(pipe, "{\"ok\":true}");
                    byte[] inBuf = new byte[16384];
                    int nr;
                    while ((nr = await pipe.ReadAsync(inBuf, 0, inBuf.Length)) > 0)
                    {
                        await targetGate.WaitAsync();
                        try
                        {
                            await targetStdin.WriteAsync(inBuf, 0, nr);
                            await targetStdin.FlushAsync();
                        }
                        finally
                        {
                            targetGate.Release();
                        }
                    }
                    try { targetStdin.Close(); } catch { }
                    return;
                }

                if (cmd.IndexOf("\"mcp\"", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    WriteLineUtf8(pipe, "{\"ok\":false,\"error\":\"Unknown pipe command\"}");
                    return;
                }

                string connId = ExtractJsonStringField(cmd, "connId") ?? Guid.NewGuid().ToString("N");

                if (!File.Exists(NodeExePath) || !File.Exists(DshBinJsPath) || !File.Exists(HelperExePath))
                {
                    WriteLineUtf8(pipe, "{\"ok\":false,\"error\":\"Remote CUA runtime files are incomplete\"}");
                    return;
                }

                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = NodeExePath,
                    Arguments = "\"" + DshBinJsPath + "\" --profile cua-mcp",
                    WorkingDirectory = WorkspaceDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                List<string> keysToRemove = new List<string>();
                foreach (System.Collections.DictionaryEntry de in psi.EnvironmentVariables)
                {
                    string k = Convert.ToString(de.Key);
                    if (k != null && (k.StartsWith("DSH_", StringComparison.OrdinalIgnoreCase) || k.StartsWith("LIBRESANDBOX", StringComparison.OrdinalIgnoreCase)))
                    {
                        keysToRemove.Add(k);
                    }
                }
                foreach (string k in keysToRemove) psi.EnvironmentVariables.Remove(k);

                psi.EnvironmentVariables["DSH_HOME"] = DshHomeDir;
                psi.EnvironmentVariables["DSH_CUA_CONSENT"] = "elicit";
                psi.EnvironmentVariables["DSH_PERMISSION_MODE"] = "workspace-write";
                psi.EnvironmentVariables["DSH_CUA_WORKSPACE"] = WorkspaceDir;

                Process child = null;
                Interlocked.Increment(ref ActiveMcpConnections);
                try
                {
                    child = Process.Start(psi);
                    WriteLineUtf8(pipe, "{\"ok\":true,\"pid\":" + child.Id + "}");

                    string errLogPath = Path.Combine(BaseDir, "logs", "cua-mcp-stderr.log");
                    Directory.CreateDirectory(Path.GetDirectoryName(errLogPath));
                    Task stderrTask = Task.Run(async () =>
                    {
                        try
                        {
                            string line;
                            while ((line = await child.StandardError.ReadLineAsync()) != null)
                            {
                                try
                                {
                                    File.AppendAllText(errLogPath, DateTime.UtcNow.ToString("o") + " " + line + Environment.NewLine);
                                }
                                catch { }
                            }
                        }
                        catch { }
                    });

                    Stream childIn = child.StandardInput.BaseStream;
                    Stream childOut = child.StandardOutput.BaseStream;
                    SemaphoreSlim inGate = new SemaphoreSlim(1, 1);
                    McpStdinMap[connId] = childIn;
                    McpStdinLocks[connId] = inGate;

                    Task pipeToChild = Task.Run(async () =>
                    {
                        byte[] buf = new byte[16384];
                        try
                        {
                            int n;
                            while ((n = await pipe.ReadAsync(buf, 0, buf.Length)) > 0)
                            {
                                await inGate.WaitAsync();
                                try
                                {
                                    await childIn.WriteAsync(buf, 0, n);
                                    await childIn.FlushAsync();
                                }
                                finally
                                {
                                    inGate.Release();
                                }
                            }
                        }
                        catch { }
                    });

                    Task childToPipe = Task.Run(async () =>
                    {
                        byte[] buf = new byte[32768];
                        try
                        {
                            int n;
                            while ((n = await childOut.ReadAsync(buf, 0, buf.Length)) > 0)
                            {
                                await pipe.WriteAsync(buf, 0, n);
                                await pipe.FlushAsync();
                            }
                        }
                        catch { }
                    });

                    await Task.WhenAny(pipeToChild, childToPipe);
                    try { childIn.Close(); } catch { }
                    if (!child.WaitForExit(5000))
                    {
                        try { child.Kill(); } catch { }
                    }
                    await Task.WhenAll(
                        pipeToChild.ContinueWith(_ => { }),
                        childToPipe.ContinueWith(_ => { }),
                        stderrTask.ContinueWith(_ => { }));
                }
                finally
                {
                    Stream remS;
                    SemaphoreSlim remL;
                    McpStdinMap.TryRemove(connId, out remS);
                    McpStdinLocks.TryRemove(connId, out remL);
                    Interlocked.Decrement(ref ActiveMcpConnections);
                    if (child != null)
                    {
                        try { if (!child.HasExited) child.Kill(); } catch { }
                        child.Dispose();
                    }
                }
            }
        }

        private static IFormatProvider CultureInfoInvariant()
        {
            return System.Globalization.CultureInfo.InvariantCulture;
        }
    }
}
