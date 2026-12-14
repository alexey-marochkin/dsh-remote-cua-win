using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

namespace DevosRemoteCuaHelper
{
    internal sealed class CuaProtocolFailure : Exception
    {
        public string Code { get; private set; }
        public CuaProtocolFailure(string code, string message) : base(message)
        {
            Code = code;
        }
    }

    internal sealed class AppRecord
    {
        public string AppHandle;
        public string ExecutablePath;
        public string Name;
        public string AuthId;
    }

    internal sealed class SnapshotRecord
    {
        public string SnapshotId;
        public string AppHandle;
        public IntPtr ScopeHwnd;
        public Dictionary<string, AutomationElement> Elements = new Dictionary<string, AutomationElement>(StringComparer.Ordinal);
        public Dictionary<string, Point> ElementCenters = new Dictionary<string, Point>(StringComparer.Ordinal);
        public Dictionary<string, IntPtr> ElementWindows = new Dictionary<string, IntPtr>(StringComparer.Ordinal);
    }

    internal sealed class HeldInputRecord
    {
        public string Kind; // "key" | "mouse"
        public string AppHandle;
        public string WindowId;
        public IntPtr TargetHwnd;
        public string KeyName;
        public int VkCode;
        public string MouseButton;
        public int ClientX;
        public int ClientY;
    }

    internal sealed class ConnectionState
    {
        public int MaxRequestBytes = 1048576;
        public int MaxResponseBytes = 16777216;
        public int MaxElements = 2000;
        public int MaxDepth = 25;
        public int MaxClickHoldMs = 5000;
        public readonly Dictionary<string, AppRecord> Apps = new Dictionary<string, AppRecord>(StringComparer.Ordinal);
        public readonly Dictionary<string, SnapshotRecord> Snapshots = new Dictionary<string, SnapshotRecord>(StringComparer.Ordinal);
        public readonly List<HeldInputRecord> HeldInputs = new List<HeldInputRecord>();
    }

    internal static class Win32Api
    {
        public const int WTS_ACTIVE = 0;
        public const int WTS_DISCONNECTED = 4;
        public const int WTSConnectState = 8;
        public const uint DESKTOP_READOBJECTS = 0x0001;
        public const int UOI_NAME = 2;
        public const int SW_RESTORE = 9;
        public const int SW_SHOWNOACTIVATE = 4;
        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;

        public const uint WM_NULL = 0x0000;
        public const uint WM_SETTEXT = 0x000C;
        public const uint WM_CLOSE = 0x0010;
        public const uint WM_KEYDOWN = 0x0100;
        public const uint WM_KEYUP = 0x0101;
        public const uint WM_CHAR = 0x0102;
        public const uint WM_MOUSEMOVE = 0x0200;
        public const uint WM_LBUTTONDOWN = 0x0201;
        public const uint WM_LBUTTONUP = 0x0202;
        public const uint WM_LBUTTONDBLCLK = 0x0203;
        public const uint WM_RBUTTONDOWN = 0x0204;
        public const uint WM_RBUTTONUP = 0x0205;
        public const uint WM_MBUTTONDOWN = 0x0207;
        public const uint WM_MBUTTONUP = 0x0208;
        public const uint WM_MOUSEWHEEL = 0x020A;
        public const uint WM_MOUSEHWHEEL = 0x020E;
        public const uint WM_PASTE = 0x0302;
        public const uint EM_SETSEL = 0x00B1;

        public const uint MK_LBUTTON = 0x0001;
        public const uint MK_RBUTTON = 0x0002;
        public const uint MK_SHIFT = 0x0004;
        public const uint MK_CONTROL = 0x0008;
        public const uint MK_MBUTTON = 0x0010;

        public const uint SMTO_ABORTIFHUNG = 0x0002;
        public const uint PW_RENDERFULLCONTENT = 0x00000002;
        public const uint CWP_SKIPINVISIBLE = 0x0001;
        public const uint CWP_SKIPDISABLED = 0x0002;
        public const uint CWP_SKIPTRANSPARENT = 0x0004;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left, Top, Right, Bottom;
            public int Width { get { return Right - Left; } }
            public int Height { get { return Bottom - Top; } }
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X, Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct BITMAPINFOHEADER
        {
            public uint biSize;
            public int biWidth;
            public int biHeight;
            public ushort biPlanes;
            public ushort biBitCount;
            public uint biCompression;
            public uint biSizeImage;
            public int biXPelsPerMeter;
            public int biYPelsPerMeter;
            public uint biClrUsed;
            public uint biClrImportant;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct BITMAPINFO
        {
            public BITMAPINFOHEADER bmiHeader;
        }

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool WTSQuerySessionInformationW(IntPtr hServer, int sessionId, int wtsInfoClass, out IntPtr ppBuffer, out int pBytesReturned);

        [DllImport("wtsapi32.dll")]
        public static extern void WTSFreeMemory(IntPtr pMemory);

        [DllImport("kernel32.dll")]
        public static extern bool ProcessIdToSessionId(uint dwProcessId, out uint pSessionId);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool QueryFullProcessImageNameW(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool CloseDesktop(IntPtr hDesktop);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool GetUserObjectInformationW(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextLengthW(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("dwmapi.dll")]
        public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

        [DllImport("user32.dll")]
        public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);

        [DllImport("user32.dll")]
        public static extern IntPtr ChildWindowFromPointEx(IntPtr hwndParent, POINT pt, uint uFlags);

        [DllImport("user32.dll")]
        public static extern uint MapVirtualKeyW(uint uCode, uint uMapType);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern IntPtr CreateCompatibleDC(IntPtr hdc);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint usage, out IntPtr ppvBits, IntPtr hSection, uint offset);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern IntPtr SelectObject(IntPtr hdc, IntPtr h);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern bool DeleteObject(IntPtr ho);
    }

    internal static class Program
    {
        private static int CurrentSessionId;
        private static SecurityIdentifier CurrentUserSid;
        private static bool IsElevated;
        private static string SelfExePath;
        private static int NextAppSeq = 0;
        private static int NextSnapSeq = 0;

        private static string LogFilePath;
        private static readonly object LogGate = new object();

        private static void LogDiag(string msg)
        {
            if (string.IsNullOrEmpty(LogFilePath)) return;
            try
            {
                lock (LogGate)
                {
                    File.AppendAllText(LogFilePath, DateTime.UtcNow.ToString("o") + " " + msg + Environment.NewLine);
                }
            }
            catch { }
        }

        private static int Main(string[] args)
        {
            try
            {
                try
                {
                    Win32Api.SetThreadDpiAwarenessContext(new IntPtr(-4));
                }
                catch { }

                using (Process me = Process.GetCurrentProcess())
                {
                    CurrentSessionId = me.SessionId;
                    SelfExePath = AssemblyPath();
                }
                LogFilePath = Path.Combine(Path.GetDirectoryName(SelfExePath) ?? ".", "remote-cua-helper.log");

                if (CurrentSessionId <= 0)
                {
                    Console.Error.WriteLine("remote-cua-helper requires an interactive user session (SessionId > 0).");
                    return 2;
                }

                WindowsIdentity wi = WindowsIdentity.GetCurrent();
                CurrentUserSid = wi.User;
                WindowsPrincipal wp = new WindowsPrincipal(wi);
                IsElevated = wp.IsInRole(WindowsBuiltInRole.Administrator);

                string instanceId = GetArg(args, "--instance-id") ?? Guid.NewGuid().ToString("N");
                string runtimeKey = GetArg(args, "--runtime-key") ?? ComputeFileSha256(SelfExePath);
                int connectTimeoutMs = ParseIntArg(args, "--connect-timeout-ms", 600000);
                int graceMs = ParseIntArg(args, "--grace-ms", 60000);
                int hostPid = ParseIntArg(args, "--host-pid", 0);

                string pipeShortName = "devos-remote-cua-helper-" + instanceId;
                string pipeEndpoint = @"\\.\pipe\" + pipeShortName;

                CancellationTokenSource cts = new CancellationTokenSource();

                // Завершаем сервис при реальном выходе родительского процесса DSH или закрытии stdin
                if (hostPid > 0)
                {
                    Task.Run(() =>
                    {
                        while (!cts.IsCancellationRequested)
                        {
                            Thread.Sleep(2000);
                            try
                            {
                                using (Process hp = Process.GetProcessById(hostPid))
                                {
                                    if (hp.HasExited) break;
                                }
                            }
                            catch (ArgumentException)
                            {
                                // Процесс с таким PID действительно завершился
                                break;
                            }
                            catch
                            {
                                // Ошибка прав доступа к дескриптору не означает выход процесса
                            }
                        }
                        LogDiag("Host PID " + hostPid + " exited -> shutting down");
                        cts.Cancel();
                    });
                }

                Task.Run(() =>
                {
                    try
                    {
                        Stream sIn = Console.OpenStandardInput();
                        byte[] b = new byte[64];
                        while (sIn.Read(b, 0, b.Length) > 0) { }
                    }
                    catch (Exception ex)
                    {
                        LogDiag("stdin error: " + ex.Message);
                    }
                    LogDiag("stdin EOF -> shutting down");
                    cts.Cancel();
                });

                PipeSecurity pipeSec = new PipeSecurity();
                pipeSec.SetOwner(CurrentUserSid);
                pipeSec.SetAccessRuleProtection(true, false);
                pipeSec.AddAccessRule(new PipeAccessRule(CurrentUserSid, PipeAccessRights.FullControl, AccessControlType.Allow));
                if (wi.Owner != null && !wi.Owner.Equals(CurrentUserSid))
                {
                    pipeSec.AddAccessRule(new PipeAccessRule(wi.Owner, PipeAccessRights.FullControl, AccessControlType.Allow));
                }

                // Создаём первый экземпляр слушающего Pipe до отправки кадра ready в stdout
                NamedPipeServerStream firstPipe = CreateServerPipe(pipeShortName, pipeSec);
                LogDiag("Started pipe server: " + pipeEndpoint + " session=" + CurrentSessionId);

                var readyFrame = new Dictionary<string, object>
                {
                    { "type", "ready" },
                    { "protocol", 1 },
                    { "runtimeKey", runtimeKey },
                    { "instanceId", instanceId },
                    { "endpoint", pipeEndpoint },
                    { "launcherId", instanceId }
                };
                Console.Out.Write(ToJson(readyFrame) + "\n");
                Console.Out.Flush();

                AcceptLoop(firstPipe, pipeShortName, pipeSec, instanceId, runtimeKey, connectTimeoutMs, graceMs, cts.Token);
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("Helper startup error: " + ex);
                return 1;
            }
        }

        private static NamedPipeServerStream CreateServerPipe(string pipeShortName, PipeSecurity pipeSec)
        {
            return new NamedPipeServerStream(
                pipeShortName,
                PipeDirection.InOut,
                NamedPipeServerStream.MaxAllowedServerInstances,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous,
                65536,
                65536,
                pipeSec);
        }

        private static void AcceptLoop(
            NamedPipeServerStream initialPipe,
            string pipeShortName,
            PipeSecurity pipeSec,
            string instanceId,
            string runtimeKey,
            int connectTimeoutMs,
            int graceMs,
            CancellationToken token)
        {
            NamedPipeServerStream current = initialPipe;
            int activeConnections = 0;

            while (!token.IsCancellationRequested)
            {
                try
                {
                    Task waitTask = Task.Factory.FromAsync(current.BeginWaitForConnection, current.EndWaitForConnection, null);
                    int timeout = Volatile.Read(ref activeConnections) == 0 ? connectTimeoutMs : Timeout.Infinite;
                    bool signaled = waitTask.Wait(timeout, token);
                    if (!signaled)
                    {
                        if (Volatile.Read(ref activeConnections) == 0)
                        {
                            try { current.Dispose(); } catch { }
                            return;
                        }
                        continue;
                    }

                    NamedPipeServerStream accepted = current;
                    current = CreateServerPipe(pipeShortName, pipeSec);

                    Interlocked.Increment(ref activeConnections);
                    Task.Run(async () =>
                    {
                        try
                        {
                            await HandleConnectionAsync(accepted, instanceId, runtimeKey, token);
                        }
                        catch (Exception connEx)
                        {
                            LogDiag("HandleConnectionAsync error: " + connEx);
                        }
                        finally
                        {
                            try { accepted.Dispose(); } catch { }
                            Interlocked.Decrement(ref activeConnections);
                        }
                    });
                }
                catch (OperationCanceledException)
                {
                    try { current.Dispose(); } catch { }
                    return;
                }
                catch (Exception loopEx)
                {
                    LogDiag("AcceptLoop error: " + loopEx);
                    try { current.Dispose(); } catch { }
                    if (token.IsCancellationRequested) return;
                    Thread.Sleep(50);
                    current = CreateServerPipe(pipeShortName, pipeSec);
                }
            }
        }

        private static async Task HandleConnectionAsync(NamedPipeServerStream pipe, string instanceId, string runtimeKey, CancellationToken serverToken)
        {
            ConnectionState state = new ConnectionState();
            SemaphoreSlim writeLock = new SemaphoreSlim(1, 1);

            string helloLine = await ReadLineUtf8Async(pipe, 65536, serverToken);
            if (string.IsNullOrEmpty(helloLine)) { LogDiag("Empty helloLine"); return; }

            var hello = ParseJsonObj(helloLine);
            string type = GetStr(hello, "type");
            string clientKey = GetStr(hello, "runtimeKey");
            if (!string.Equals(type, "hello", StringComparison.Ordinal) ||
                !string.Equals(clientKey, runtimeKey, StringComparison.Ordinal))
            {
                LogDiag("Hello mismatch: type=" + type + " clientKey=" + clientKey + " expected=" + runtimeKey);
                return;
            }

            var cfg = GetDict(hello, "config");
            if (cfg != null)
            {
                state.MaxRequestBytes = GetInt(cfg, "maxRequestBytes", state.MaxRequestBytes);
                state.MaxResponseBytes = GetInt(cfg, "maxResponseBytes", state.MaxResponseBytes);
                state.MaxClickHoldMs = GetInt(cfg, "maxClickHoldMs", state.MaxClickHoldMs);
                if (state.MaxClickHoldMs <= 0)
                {
                    LogDiag("Invalid maxClickHoldMs <= 0");
                    return;
                }
            }

            var readyReply = new Dictionary<string, object>
            {
                { "type", "ready" },
                { "protocol", 1 },
                { "runtimeKey", runtimeKey },
                { "instanceId", instanceId }
            };
            await WriteJsonLineAsync(pipe, writeLock, readyReply);

            try
            {
                while (!serverToken.IsCancellationRequested && pipe.IsConnected)
                {
                    string line = await ReadLineUtf8Async(pipe, Math.Max(65536, state.MaxRequestBytes + 4096), serverToken);
                    if (line == null) break;
                    if (line.Length == 0) continue;

                    Dictionary<string, object> frame;
                    try
                    {
                        frame = ParseJsonObj(line);
                    }
                    catch
                    {
                        continue;
                    }

                    string frameType = GetStr(frame, "type");
                    if (string.Equals(frameType, "close", StringComparison.Ordinal))
                    {
                        ReleaseAllHeldInputs(state);
                        await WriteJsonLineAsync(pipe, writeLock, new Dictionary<string, object> { { "type", "closed" } });
                        break;
                    }
                    if (string.Equals(frameType, "cancel", StringComparison.Ordinal))
                    {
                        // Операции выполняются синхронно-последовательно в STA-очереди с короткими таймаутами
                        continue;
                    }

                    string reqId = GetStr(frame, "id");
                    string method = GetStr(frame, "method");
                    var reqParams = GetDict(frame, "params") ?? new Dictionary<string, object>();

                    if (string.IsNullOrEmpty(reqId) || string.IsNullOrEmpty(method)) continue;

                    Dictionary<string, object> response;
                    try
                    {
                        object result = RunOnSta(() => DispatchOperation(state, method, reqParams));
                        response = new Dictionary<string, object>
                        {
                            { "id", reqId },
                            { "result", result }
                        };
                    }
                    catch (CuaProtocolFailure cpf)
                    {
                        response = new Dictionary<string, object>
                        {
                            { "id", reqId },
                            { "error", new Dictionary<string, object> { { "code", cpf.Code }, { "message", cpf.Message } } }
                        };
                    }
                    catch (Exception ex)
                    {
                        response = new Dictionary<string, object>
                        {
                            { "id", reqId },
                            { "error", new Dictionary<string, object> { { "code", "NATIVE_OPERATION" }, { "message", ex.Message } } }
                        };
                    }

                    await WriteJsonLineAsync(pipe, writeLock, response);
                }
            }
            finally
            {
                ReleaseAllHeldInputs(state);
            }
        }

        private static readonly BlockingCollection<Action> StaQueue = new BlockingCollection<Action>();
        private static Thread StaThread;
        private static readonly object StaInitLock = new object();

        private static void EnsureStaWorker()
        {
            if (StaThread != null) return;
            lock (StaInitLock)
            {
                if (StaThread != null) return;
                Thread t = new Thread(() =>
                {
                    try { Win32Api.SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { }
                    foreach (Action work in StaQueue.GetConsumingEnumerable())
                    {
                        try { work(); } catch { }
                    }
                });
                t.Name = "RemoteCuaStaDispatcher";
                t.IsBackground = true;
                t.SetApartmentState(ApartmentState.STA);
                t.Start();
                StaThread = t;
            }
        }

        private static T RunOnSta<T>(Func<T> action)
        {
            EnsureStaWorker();
            T result = default(T);
            Exception caught = null;
            using (ManualResetEventSlim done = new ManualResetEventSlim(false))
            {
                StaQueue.Add(() =>
                {
                    try
                    {
                        result = action();
                    }
                    catch (Exception ex)
                    {
                        caught = ex;
                    }
                    finally
                    {
                        done.Set();
                    }
                });
                done.Wait();
            }
            if (caught != null)
            {
                if (caught is CuaProtocolFailure) throw (CuaProtocolFailure)caught;
                throw new Exception(caught.Message, caught);
            }
            return result;
        }

        // ==================== СОСТОЯНИЕ СЕАНСА WTS ====================

        private static int GetCurrentWtsState()
        {
            IntPtr buf = IntPtr.Zero;
            int bytes = 0;
            if (Win32Api.WTSQuerySessionInformationW(IntPtr.Zero, CurrentSessionId, Win32Api.WTSConnectState, out buf, out bytes))
            {
                try
                {
                    if (bytes >= 4 && buf != IntPtr.Zero) return Marshal.ReadInt32(buf);
                }
                finally
                {
                    if (buf != IntPtr.Zero) Win32Api.WTSFreeMemory(buf);
                }
            }
            return -1;
        }

        private static bool IsSessionLocked(out int wtsState)
        {
            wtsState = GetCurrentWtsState();
            if (CurrentSessionId <= 0) return true;
            if (wtsState == Win32Api.WTS_DISCONNECTED)
            {
                // Отключённый RDP-сеанс владельца: фоновый контур UIA + PrintWindow(2) + PostMessage разрешён
                return false;
            }
            if (wtsState == Win32Api.WTS_ACTIVE)
            {
                IntPtr desk = Win32Api.OpenInputDesktop(0, false, Win32Api.DESKTOP_READOBJECTS);
                if (desk == IntPtr.Zero) return true;
                try
                {
                    StringBuilder sb = new StringBuilder(128);
                    int needed;
                    if (!Win32Api.GetUserObjectInformationW(desk, Win32Api.UOI_NAME, sb, sb.Capacity * 2, out needed))
                        return true;
                    return !string.Equals(sb.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
                }
                finally
                {
                    Win32Api.CloseDesktop(desk);
                }
            }
            return true;
        }

        private static void RequireInteractiveOrDisconnectedSession(out int wtsState)
        {
            if (IsSessionLocked(out wtsState))
            {
                throw new CuaProtocolFailure("SESSION_LOCKED", "Unlock the Windows desktop session before observing or operating windows.");
            }
        }

        // ==================== ДИСПЕТЧЕР ОПЕРАЦИЙ ====================

        private static object DispatchOperation(ConnectionState state, string method, Dictionary<string, object> p)
        {
            int wtsState;
            switch (method)
            {
                case "permissionStatus":
                {
                    bool locked = IsSessionLocked(out wtsState);
                    return new Dictionary<string, object>
                    {
                        { "platform", "windows" },
                        { "sessionLocked", locked },
                        { "captureAvailable", true },
                        { "elevated", IsElevated },
                        { "helper", new Dictionary<string, object> { { "path", SelfExePath }, { "name", "remote-cua-helper" } } }
                    };
                }
                case "getCapabilities":
                {
                    bool locked = IsSessionLocked(out wtsState);
                    return new Dictionary<string, object>
                    {
                        { "permissions", new Dictionary<string, object> { { "accessibility", true }, { "screenRecording", true } } },
                        { "sessionLocked", locked }
                    };
                }
                case "applicationIcons":
                    return HandleApplicationIcons(p);
                case "getHeldInputs":
                    return FormatHeldInputs(state);
                case "releaseHeldInputs":
                    return ReleaseAllHeldInputs(state);
                case "takeWindowActivity":
                    return new object[0];
                case "listApps":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleListApps();
                case "findApps":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleFindApps(p);
                case "getApp":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleGetApp(state, p);
                case "launchApp":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleLaunchApp(state, p);
                case "listWindows":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleListWindows(state, p);
                case "activate":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleActivate(state, p, wtsState);
                case "show":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleShow(state, p);
                case "getState":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleGetState(state, p);
                case "listActions":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleListActions(state, p);
                case "getActionSchema":
                    return HandleGetActionSchema(p);
                case "invoke":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleInvoke(state, p);
                case "performAction":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandlePerformAction(state, p);
                case "setValue":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleSetValue(state, p);
                case "selectText":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleSelectText(state, p);
                case "screenshot":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleScreenshot(state, p, wtsState);
                case "mouseMove":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleMouseMove(state, p);
                case "toggleMouse":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleToggleMouse(state, p);
                case "click":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleClick(state, p);
                case "drag":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleDrag(state, p);
                case "scroll":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleScroll(state, p);
                case "typeText":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleTypeText(state, p);
                case "paste":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandlePaste(state, p);
                case "pressKey":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandlePressKey(state, p);
                case "sendKeyEvent":
                    RequireInteractiveOrDisconnectedSession(out wtsState);
                    return HandleSendKeyEvent(state, p);
                default:
                    throw new CuaProtocolFailure("UNSUPPORTED", "Unsupported CUA method: " + method);
            }
        }

        // ==================== ОБНАРУЖЕНИЕ ОКОН И ПРИЛОЖЕНИЙ (ТОЛЬКО СВОЙ SESSION ID) ====================

        private sealed class RawWinInfo
        {
            public IntPtr Hwnd;
            public uint Pid;
            public string ExePath;
            public string AppName;
            public string Title;
            public Win32Api.RECT Bounds;
            public bool Minimized;
        }

        private static Win32Api.RECT GetVisibleWindowBounds(IntPtr hWnd)
        {
            Win32Api.RECT ext;
            if (Win32Api.DwmGetWindowAttribute(hWnd, Win32Api.DWMWA_EXTENDED_FRAME_BOUNDS, out ext, Marshal.SizeOf(typeof(Win32Api.RECT))) == 0 &&
                ext.Width > 0 && ext.Height > 0)
            {
                return ext;
            }
            Win32Api.RECT wr;
            Win32Api.GetWindowRect(hWnd, out wr);
            return wr;
        }

        private static string GetWindowTitle(IntPtr hWnd)
        {
            int len = Win32Api.GetWindowTextLengthW(hWnd);
            StringBuilder sb = new StringBuilder(Math.Max(256, len + 4));
            int n = Win32Api.GetWindowTextW(hWnd, sb, sb.Capacity);
            return n > 0 ? sb.ToString() : "";
        }

        private static string GetWindowClass(IntPtr hWnd)
        {
            StringBuilder sb = new StringBuilder(128);
            int n = Win32Api.GetClassNameW(hWnd, sb, sb.Capacity);
            return n > 0 ? sb.ToString() : "";
        }

        private static List<RawWinInfo> EnumerateSessionWindows()
        {
            var list = new List<RawWinInfo>();
            var pidCache = new Dictionary<uint, Tuple<int, string, string>>();

            Win32Api.EnumWindows((hWnd, lParam) =>
            {
                if (!Win32Api.IsWindowVisible(hWnd)) return true;
                string cls = GetWindowClass(hWnd);
                if (cls == "Progman" || cls == "Shell_TrayWnd" || cls == "WorkerW") return true;

                uint pid;
                Win32Api.GetWindowThreadProcessId(hWnd, out pid);
                if (pid == 0) return true;

                Tuple<int, string, string> meta;
                if (!pidCache.TryGetValue(pid, out meta))
                {
                    uint sessId = 0;
                    if (!Win32Api.ProcessIdToSessionId(pid, out sessId) || (int)sessId != CurrentSessionId)
                    {
                        pidCache[pid] = Tuple.Create(-1, (string)null, (string)null);
                        return true;
                    }
                    string exe = null;
                    string appName = null;
                    IntPtr hProc = Win32Api.OpenProcess(0x1000u, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
                    if (hProc != IntPtr.Zero)
                    {
                        try
                        {
                            StringBuilder psb = new StringBuilder(1024);
                            uint sz = (uint)psb.Capacity;
                            if (Win32Api.QueryFullProcessImageNameW(hProc, 0, psb, ref sz) && sz > 0)
                            {
                                exe = psb.ToString(0, (int)sz);
                            }
                        }
                        finally
                        {
                            Win32Api.CloseHandle(hProc);
                        }
                    }
                    if (!string.IsNullOrEmpty(exe))
                    {
                        appName = Path.GetFileNameWithoutExtension(exe);
                        try
                        {
                            var fvi = FileVersionInfo.GetVersionInfo(exe);
                            if (!string.IsNullOrWhiteSpace(fvi.FileDescription)) appName = fvi.FileDescription.Trim();
                        }
                        catch { }
                    }
                    else
                    {
                        try
                        {
                            using (Process pr = Process.GetProcessById((int)pid))
                            {
                                appName = pr.ProcessName;
                            }
                        }
                        catch
                        {
                            pidCache[pid] = Tuple.Create(-1, (string)null, (string)null);
                            return true;
                        }
                    }
                    meta = Tuple.Create((int)sessId, exe ?? appName, appName ?? "Application");
                    pidCache[pid] = meta;
                }

                if (meta.Item1 != CurrentSessionId || string.IsNullOrEmpty(meta.Item2)) return true;

                bool iconic = Win32Api.IsIconic(hWnd);
                Win32Api.RECT b = GetVisibleWindowBounds(hWnd);
                if (!iconic && (b.Width < 24 || b.Height < 24)) return true;

                string title = GetWindowTitle(hWnd);
                if (string.IsNullOrWhiteSpace(title) && cls == "IME" || cls == "MSCTFIME UI") return true;

                list.Add(new RawWinInfo
                {
                    Hwnd = hWnd,
                    Pid = pid,
                    ExePath = meta.Item2,
                    AppName = meta.Item3,
                    Title = title,
                    Bounds = b,
                    Minimized = iconic
                });
                return true;
            }, IntPtr.Zero);

            return list;
        }

        private static object HandleListApps()
        {
            var wins = EnumerateSessionWindows();
            var byExe = new Dictionary<string, RawWinInfo>(StringComparer.Ordinal);
            foreach (var w in wins)
            {
                if (!byExe.ContainsKey(w.ExePath)) byExe[w.ExePath] = w;
            }
            var rows = new List<object>();
            foreach (var kv in byExe)
            {
                rows.Add(new Dictionary<string, object>
                {
                    { "id", kv.Key },
                    { "identity", null },
                    { "name", kv.Value.AppName },
                    { "isRunning", true },
                    { "pid", (int)kv.Value.Pid }
                });
            }
            return rows.ToArray();
        }

        private static List<Tuple<string, string>> ScanInstalledExeShortcuts()
        {
            var results = new List<Tuple<string, string>>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            // Известные пути на сервере (1С, системные утилиты) + Start Menu
            string[] roots = new[]
            {
                @"C:\Program Files\1cv8",
                @"C:\Program Files (x86)\1cv8",
                Environment.SystemDirectory
            };

            string[] sysExes = new[] { "notepad.exe", "mmc.exe", "cmd.exe", "powershell.exe", "taskmgr.exe" };
            foreach (string se in sysExes)
            {
                string p = Path.Combine(Environment.SystemDirectory, se);
                if (File.Exists(p) && seen.Add(p))
                {
                    results.Add(Tuple.Create(p, Path.GetFileNameWithoutExtension(p)));
                }
            }

            foreach (string r in new[] { @"C:\Program Files\1cv8", @"C:\Program Files (x86)\1cv8" })
            {
                if (!Directory.Exists(r)) continue;
                try
                {
                    foreach (string dir in Directory.GetDirectories(r))
                    {
                        foreach (string binName in new[] { "1cv8c.exe", "1cv8.exe", "1cv8s.exe" })
                        {
                            string p = Path.Combine(dir, "bin", binName);
                            if (File.Exists(p) && seen.Add(p))
                            {
                                results.Add(Tuple.Create(p, "1C:Enterprise " + Path.GetFileName(dir) + " (" + binName + ")"));
                            }
                        }
                    }
                }
                catch { }
            }

            string common1c = @"C:\Program Files\1cv8\common\1cestart.exe";
            if (File.Exists(common1c) && seen.Add(common1c))
            {
                results.Add(Tuple.Create(common1c, "1C:Enterprise Starter (1cestart.exe)"));
            }

            return results;
        }

        private static object HandleFindApps(Dictionary<string, object> p)
        {
            string query = p.ContainsKey("query") && p["query"] != null ? Convert.ToString(p["query"]) : null;
            if (query != null && query.Length > 0 && string.IsNullOrWhiteSpace(query))
            {
                throw new CuaProtocolFailure("INVALID_ARGUMENT", "Whitespace-only findApps query is not allowed");
            }
            int maxMatches = GetInt(p, "maxAppMatches", 50);

            var running = EnumerateSessionWindows();
            var rows = new List<Dictionary<string, object>>();
            var added = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            if (!string.IsNullOrEmpty(query) && Path.IsPathRooted(query) && File.Exists(query))
            {
                string full = Path.GetFullPath(query);
                RawWinInfo rw = running.Find(w => string.Equals(w.ExePath, full, StringComparison.OrdinalIgnoreCase));
                var rec = new Dictionary<string, object>
                {
                    { "id", full },
                    { "identity", null },
                    { "displayName", Path.GetFileNameWithoutExtension(full) },
                    { "isRunning", rw != null }
                };
                if (rw != null) rec["pid"] = (int)rw.Pid;
                return new object[] { rec };
            }

            foreach (var w in running)
            {
                if (!added.Add(w.ExePath)) continue;
                if (string.IsNullOrEmpty(query) ||
                    w.AppName.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0 ||
                    w.ExePath.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0 ||
                    w.Title.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    rows.Add(new Dictionary<string, object>
                    {
                        { "id", w.ExePath },
                        { "identity", null },
                        { "displayName", w.AppName },
                        { "isRunning", true },
                        { "pid", (int)w.Pid }
                    });
                }
            }

            foreach (var item in ScanInstalledExeShortcuts())
            {
                if (!added.Add(item.Item1)) continue;
                if (string.IsNullOrEmpty(query) ||
                    item.Item2.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0 ||
                    item.Item1.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    rows.Add(new Dictionary<string, object>
                    {
                        { "id", item.Item1 },
                        { "identity", null },
                        { "displayName", item.Item2 },
                        { "isRunning", false }
                    });
                }
            }

            if (!string.IsNullOrEmpty(query) && rows.Count > maxMatches)
            {
                throw new CuaProtocolFailure("TOO_MANY_MATCHES", "Query matched too many applications; refine the search string.");
            }
            return rows.ToArray();
        }

        private static object HandleGetApp(ConnectionState state, Dictionary<string, object> p)
        {
            string selector = GetStr(p, "selector");
            if (string.IsNullOrWhiteSpace(selector))
                throw new CuaProtocolFailure("INVALID_ARGUMENT", "Application selector is required");

            var wins = EnumerateSessionWindows();
            RawWinInfo match = null;
            uint parsedPid;
            if (uint.TryParse(selector, out parsedPid))
            {
                match = wins.Find(w => w.Pid == parsedPid);
            }
            if (match == null)
            {
                match = wins.Find(w => string.Equals(w.ExePath, selector, StringComparison.OrdinalIgnoreCase));
            }
            if (match == null)
            {
                match = wins.Find(w => string.Equals(w.AppName, selector, StringComparison.OrdinalIgnoreCase));
            }

            string exePath = match != null ? match.ExePath : selector;
            bool isRunning = match != null;
            string appName = match != null ? match.AppName : Path.GetFileNameWithoutExtension(exePath);

            if (!isRunning && (!Path.IsPathRooted(exePath) || !File.Exists(exePath)))
            {
                throw new CuaProtocolFailure("APP_NOT_FOUND", "Application not found in the current user session or on disk: " + selector);
            }

            if (File.Exists(exePath))
            {
                exePath = Path.GetFullPath(exePath);
                try
                {
                    var fvi = FileVersionInfo.GetVersionInfo(exePath);
                    if (!string.IsNullOrWhiteSpace(fvi.FileDescription)) appName = fvi.FileDescription.Trim();
                }
                catch { }
            }

            string authId = ComputeSha256Hex(exePath.ToLowerInvariant());
            string appHandle = "app_" + Interlocked.Increment(ref NextAppSeq).ToString(CultureInfo.InvariantCulture);

            var appRec = new AppRecord
            {
                AppHandle = appHandle,
                ExecutablePath = exePath,
                Name = appName,
                AuthId = authId
            };
            state.Apps[appHandle] = appRec;

            var auth = new Dictionary<string, object>
            {
                { "id", authId },
                { "name", appName }
            };
            if (File.Exists(exePath))
            {
                auth["executablePath"] = exePath;
            }

            var res = new Dictionary<string, object>
            {
                { "appHandle", appHandle },
                { "name", appName },
                { "running", isRunning },
                { "authorization", auth }
            };

            string iconUri = TryExtractIconDataUri(exePath);
            if (iconUri != null) res["applicationIcon"] = iconUri;
            return res;
        }

        private static object HandleLaunchApp(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            if (!File.Exists(app.ExecutablePath))
            {
                throw new CuaProtocolFailure("APP_NOT_FOUND", "Executable does not exist: " + app.ExecutablePath);
            }
            ProcessStartInfo psi = new ProcessStartInfo
            {
                FileName = app.ExecutablePath,
                WorkingDirectory = Path.GetDirectoryName(app.ExecutablePath) ?? Environment.CurrentDirectory,
                UseShellExecute = true
            };
            Process.Start(psi);
            for (int i = 0; i < 20; i++)
            {
                Thread.Sleep(150);
                if (GetAppWindows(app).Count > 0) break;
            }
            return new Dictionary<string, object>
            {
                { "appHandle", app.AppHandle },
                { "name", app.Name },
                { "running", true }
            };
        }

        private static List<RawWinInfo> GetAppWindows(AppRecord app)
        {
            return EnumerateSessionWindows().FindAll(w =>
                string.Equals(w.ExePath, app.ExecutablePath, StringComparison.OrdinalIgnoreCase));
        }

        private static string FormatWindowId(IntPtr hWnd)
        {
            return ((long)hWnd.ToInt64()).ToString(CultureInfo.InvariantCulture);
        }

        private static IntPtr ParseWindowId(string winIdStr)
        {
            long val;
            if (string.IsNullOrEmpty(winIdStr) || !long.TryParse(winIdStr, NumberStyles.Integer, CultureInfo.InvariantCulture, out val) || val <= 0)
            {
                throw new CuaProtocolFailure("INVALID_ARGUMENT", "Invalid windowId: " + winIdStr);
            }
            return new IntPtr(val);
        }

        private static RawWinInfo RequireAppWindow(AppRecord app, string winIdStr)
        {
            IntPtr target = ParseWindowId(winIdStr);
            var wins = GetAppWindows(app);
            RawWinInfo found = wins.Find(w => w.Hwnd == target);
            if (found == null)
            {
                throw new CuaProtocolFailure("WINDOW_CHANGED", "Selected window is no longer available for this application; call getWindows() again.");
            }
            return found;
        }

        private static Dictionary<string, object> SerializeBounds(Win32Api.RECT r)
        {
            return new Dictionary<string, object>
            {
                { "x", r.Left },
                { "y", r.Top },
                { "width", Math.Max(0, r.Width) },
                { "height", Math.Max(0, r.Height) }
            };
        }

        private static object[] FormatWindowsArray(List<RawWinInfo> wins)
        {
            var arr = new object[wins.Count];
            for (int i = 0; i < wins.Count; i++)
            {
                var w = wins[i];
                arr[i] = new Dictionary<string, object>
                {
                    { "windowId", FormatWindowId(w.Hwnd) },
                    { "appName", w.AppName },
                    { "title", w.Title },
                    { "bounds", SerializeBounds(w.Bounds) },
                    { "isOnScreen", !w.Minimized },
                    { "onCurrentSpace", true }
                };
            }
            return arr;
        }

        private static object HandleListWindows(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            return FormatWindowsArray(GetAppWindows(app));
        }

        private static object HandleActivate(ConnectionState state, Dictionary<string, object> p, int wtsState)
        {
            AppRecord app = RequireApp(state, p);
            var wins = GetAppWindows(app);
            if (wins.Count == 0)
            {
                return new Dictionary<string, object> { { "dispatched", false }, { "foregroundChanged", false } };
            }
            IntPtr h = wins[0].Hwnd;
            if (Win32Api.IsIconic(h)) Win32Api.ShowWindow(h, Win32Api.SW_RESTORE);
            if (wtsState == Win32Api.WTS_ACTIVE)
            {
                IntPtr before = Win32Api.GetForegroundWindow();
                Win32Api.SetForegroundWindow(h);
                IntPtr after = Win32Api.GetForegroundWindow();
                return new Dictionary<string, object>
                {
                    { "dispatched", true },
                    { "windowId", FormatWindowId(h) },
                    { "foregroundChanged", before != after }
                };
            }
            return new Dictionary<string, object>
            {
                { "dispatched", true },
                { "windowId", FormatWindowId(h) },
                { "foregroundChanged", null }
            };
        }

        private static object HandleShow(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            var wins = GetAppWindows(app);
            RawWinInfo target = !string.IsNullOrEmpty(winId) ? RequireAppWindow(app, winId) : (wins.Count > 0 ? wins[0] : null);
            if (target == null)
            {
                return new Dictionary<string, object> { { "dispatched", false }, { "windowId", null }, { "foregroundChanged", false } };
            }
            if (Win32Api.IsIconic(target.Hwnd))
            {
                Win32Api.ShowWindow(target.Hwnd, Win32Api.SW_SHOWNOACTIVATE);
                Thread.Sleep(150);
            }
            return new Dictionary<string, object>
            {
                { "dispatched", true },
                { "windowId", FormatWindowId(target.Hwnd) },
                { "foregroundChanged", false }
            };
        }

        // ==================== UI AUTOMATION ====================

        private static object HandleGetState(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            if (string.IsNullOrEmpty(winId))
            {
                throw new CuaProtocolFailure("UNSUPPORTED", "Windows requires an explicit window for getAccessibilityTree; select a window first.");
            }

            RawWinInfo win = RequireAppWindow(app, winId);
            int maxElements = GetInt(p, "maxElements", 2000);
            int maxDepth = GetInt(p, "maxDepth", 25);
            bool details = GetBool(p, "details", false);

            string snapId = "snap_" + Interlocked.Increment(ref NextSnapSeq).ToString(CultureInfo.InvariantCulture);
            var snap = new SnapshotRecord
            {
                SnapshotId = snapId,
                AppHandle = app.AppHandle,
                ScopeHwnd = win.Hwnd
            };

            StringBuilder sb = new StringBuilder(16384);
            bool truncated = false;
            int visited = 0;

            AutomationElement root = AutomationElement.FromHandle(win.Hwnd);
            if (root != null)
            {
                WalkUiaTree(root, 0, maxDepth, maxElements, details, win.Hwnd, snap, sb, ref visited, ref truncated);
            }

            state.Snapshots[snapId] = snap;

            var allWins = GetAppWindows(app);
            IntPtr fg = Win32Api.GetForegroundWindow();
            RawWinInfo fgMatch = allWins.Find(w => w.Hwnd == fg);

            return new Dictionary<string, object>
            {
                { "appHandle", app.AppHandle },
                { "windowId", winId },
                { "focusedWindowId", fgMatch != null ? FormatWindowId(fgMatch.Hwnd) : null },
                { "snapshotId", snapId },
                { "tree", sb.ToString().TrimEnd() },
                { "windows", FormatWindowsArray(allWins) },
                { "truncated", truncated }
            };
        }

        private static void WalkUiaTree(
            AutomationElement el,
            int depth,
            int maxDepth,
            int maxElements,
            bool details,
            IntPtr rootHwnd,
            SnapshotRecord snap,
            StringBuilder sb,
            ref int visited,
            ref bool truncated)
        {
            if (visited >= maxElements)
            {
                truncated = true;
                return;
            }
            visited++;

            string elId;
            try
            {
                int[] rt = el.GetRuntimeId();
                elId = (rt != null && rt.Length > 0) ? string.Join("/", rt) : ("e" + visited.ToString(CultureInfo.InvariantCulture));
            }
            catch
            {
                elId = "e" + visited.ToString(CultureInfo.InvariantCulture);
            }
            if (snap.Elements.ContainsKey(elId))
            {
                elId = elId + "_" + visited.ToString(CultureInfo.InvariantCulture);
            }
            snap.Elements[elId] = el;

            string role = "Control";
            string name = "";
            string autoId = "";
            bool enabled = true;
            IntPtr nativeHwnd = rootHwnd;
            System.Windows.Rect rect = System.Windows.Rect.Empty;

            try { role = el.Current.ControlType != null ? el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "") : "Control"; } catch { }
            try { name = el.Current.Name ?? ""; } catch { }
            try { autoId = el.Current.AutomationId ?? ""; } catch { }
            try { enabled = el.Current.IsEnabled; } catch { }
            try
            {
                int nh = el.Current.NativeWindowHandle;
                if (nh != 0) nativeHwnd = new IntPtr(nh);
            }
            catch { }
            try { rect = el.Current.BoundingRectangle; } catch { }

            snap.ElementWindows[elId] = nativeHwnd;
            if (!rect.IsEmpty && rect.Width > 0 && rect.Height > 0 && !double.IsInfinity(rect.Left) && !double.IsNaN(rect.Left))
            {
                snap.ElementCenters[elId] = new Point((int)Math.Round(rect.Left + rect.Width / 2.0), (int)Math.Round(rect.Top + rect.Height / 2.0));
            }

            string valText = null;
            object vpObj;
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vpObj))
            {
                try { valText = ((ValuePattern)vpObj).Current.Value; } catch { }
            }

            var patterns = GetSupportedPatternNames(el);

            sb.Append(' ', depth * 2);
            sb.Append('[').Append(elId).Append("] ").Append(role);
            if (!string.IsNullOrEmpty(name)) sb.Append(" \"").Append(SanitizeInline(name, 140)).Append('"');
            if (!string.IsNullOrEmpty(autoId) && (details || string.IsNullOrEmpty(name))) sb.Append(" aid=").Append(SanitizeInline(autoId, 60));
            if (!string.IsNullOrEmpty(valText)) sb.Append(" value=\"").Append(SanitizeInline(valText, 120)).Append('"');
            if (!enabled) sb.Append(" (disabled)");
            if (patterns.Count > 0) sb.Append(" {").Append(string.Join(",", patterns)).Append('}');
            if (details && !rect.IsEmpty && !double.IsInfinity(rect.Left))
            {
                sb.AppendFormat(CultureInfo.InvariantCulture, " @({0},{1} {2}x{3})",
                    (int)Math.Round(rect.Left), (int)Math.Round(rect.Top), (int)Math.Round(rect.Width), (int)Math.Round(rect.Height));
            }
            sb.Append('\n');

            if (depth + 1 >= maxDepth) return;

            AutomationElement child = null;
            try { child = TreeWalker.ControlViewWalker.GetFirstChild(el); } catch { }
            while (child != null)
            {
                if (visited >= maxElements)
                {
                    truncated = true;
                    return;
                }
                WalkUiaTree(child, depth + 1, maxDepth, maxElements, details, nativeHwnd, snap, sb, ref visited, ref truncated);
                try { child = TreeWalker.ControlViewWalker.GetNextSibling(child); }
                catch
                {
                    sb.Append(' ', (depth + 1) * 2).Append("[Child list incomplete.]\n");
                    break;
                }
            }
        }

        private static List<string> GetSupportedPatternNames(AutomationElement el)
        {
            var list = new List<string>();
            try
            {
                foreach (AutomationPattern pat in el.GetSupportedPatterns())
                {
                    string pn = pat.ProgrammaticName.Replace("PatternIdentifiers.Pattern", "");
                    if (pn != "SynchronizedInput" && pn != "LegacyIAccessible") list.Add(pn);
                }
            }
            catch { }
            return list;
        }

        private static AutomationElement RequireElement(ConnectionState state, Dictionary<string, object> p, out SnapshotRecord snap, out string elementId)
        {
            string snapId = GetStr(p, "snapshotId");
            elementId = GetStr(p, "elementId");
            if (string.IsNullOrEmpty(snapId) || !state.Snapshots.TryGetValue(snapId, out snap))
            {
                throw new CuaProtocolFailure("STALE_SNAPSHOT", "Accessibility snapshot is missing or expired; read getAccessibilityTree() again.");
            }
            AutomationElement el;
            if (string.IsNullOrEmpty(elementId) || !snap.Elements.TryGetValue(elementId, out el))
            {
                throw new CuaProtocolFailure("ELEMENT_NOT_FOUND", "Element ID not found in the current accessibility snapshot: " + elementId);
            }
            return el;
        }

        private static object HandleListActions(ConnectionState state, Dictionary<string, object> p)
        {
            SnapshotRecord snap;
            string elId;
            AutomationElement el = RequireElement(state, p, out snap, out elId);
            var actions = new List<string>();
            object tmp;
            if (el.TryGetCurrentPattern(InvokePattern.Pattern, out tmp)) actions.Add("Invoke.Invoke");
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out tmp)) actions.Add("Value.SetValue");
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out tmp)) actions.Add("Toggle.Toggle");
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out tmp))
            {
                actions.Add("SelectionItem.Select");
                actions.Add("SelectionItem.AddToSelection");
                actions.Add("SelectionItem.RemoveFromSelection");
            }
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out tmp))
            {
                actions.Add("ExpandCollapse.Expand");
                actions.Add("ExpandCollapse.Collapse");
            }
            if (el.TryGetCurrentPattern(ScrollItemPattern.Pattern, out tmp)) actions.Add("ScrollItem.ScrollIntoView");
            if (el.TryGetCurrentPattern(WindowPattern.Pattern, out tmp)) actions.Add("Window.Close");
            return actions.ToArray();
        }

        private static object HandleGetActionSchema(Dictionary<string, object> p)
        {
            string action = GetStr(p, "action");
            bool needsStringArg = string.Equals(action, "Value.SetValue", StringComparison.Ordinal) ||
                                  string.Equals(action, "Window.SetWindowVisualState", StringComparison.Ordinal);
            return new Dictionary<string, object>
            {
                { "type", "object" },
                { "properties", new Dictionary<string, object>
                    {
                        { "argument", new Dictionary<string, object> { { "type", needsStringArg ? "string" : "null" } } }
                    }
                },
                { "required", needsStringArg ? new object[] { "argument" } : new object[0] },
                { "additionalProperties", false }
            };
        }

        private static object HandleInvoke(ConnectionState state, Dictionary<string, object> p)
        {
            SnapshotRecord snap;
            string elId;
            AutomationElement el = RequireElement(state, p, out snap, out elId);
            object pat;
            if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat))
            {
                ((InvokePattern)pat).Invoke();
                return ActionOk();
            }
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat))
            {
                ((TogglePattern)pat).Toggle();
                return ActionOk();
            }
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat))
            {
                ((SelectionItemPattern)pat).Select();
                return ActionOk();
            }
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat))
            {
                var ecp = (ExpandCollapsePattern)pat;
                if (ecp.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ecp.Expand();
                else ecp.Collapse();
                return ActionOk();
            }
            return new Dictionary<string, object> { { "dispatched", false }, { "foregroundChanged", null } };
        }

        private static object HandlePerformAction(ConnectionState state, Dictionary<string, object> p)
        {
            SnapshotRecord snap;
            string elId;
            AutomationElement el = RequireElement(state, p, out snap, out elId);
            string action = GetStr(p, "action");
            object arg = p.ContainsKey("argument") ? p["argument"] : null;
            object pat;

            switch (action)
            {
                case "Invoke.Invoke":
                    if (!el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) return ActionFalse();
                    ((InvokePattern)pat).Invoke();
                    return ActionOk();
                case "Value.SetValue":
                    return SetElementTextValue(el, snap.ElementWindows[elId], arg != null ? Convert.ToString(arg) : "");
                case "Toggle.Toggle":
                    if (!el.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) return ActionFalse();
                    ((TogglePattern)pat).Toggle();
                    return ActionOk();
                case "SelectionItem.Select":
                    if (!el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) return ActionFalse();
                    ((SelectionItemPattern)pat).Select();
                    return ActionOk();
                case "SelectionItem.AddToSelection":
                    if (!el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) return ActionFalse();
                    ((SelectionItemPattern)pat).AddToSelection();
                    return ActionOk();
                case "SelectionItem.RemoveFromSelection":
                    if (!el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) return ActionFalse();
                    ((SelectionItemPattern)pat).RemoveFromSelection();
                    return ActionOk();
                case "ExpandCollapse.Expand":
                    if (!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) return ActionFalse();
                    ((ExpandCollapsePattern)pat).Expand();
                    return ActionOk();
                case "ExpandCollapse.Collapse":
                    if (!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) return ActionFalse();
                    ((ExpandCollapsePattern)pat).Collapse();
                    return ActionOk();
                case "ScrollItem.ScrollIntoView":
                    if (!el.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pat)) return ActionFalse();
                    ((ScrollItemPattern)pat).ScrollIntoView();
                    return ActionOk();
                case "Window.Close":
                {
                    IntPtr targetHwnd = snap.ElementWindows.ContainsKey(elId) && snap.ElementWindows[elId] != IntPtr.Zero
                        ? snap.ElementWindows[elId]
                        : snap.ScopeHwnd;
                    if (targetHwnd != IntPtr.Zero && Win32Api.PostMessageW(targetHwnd, Win32Api.WM_CLOSE, IntPtr.Zero, IntPtr.Zero))
                    {
                        return ActionOk();
                    }
                    if (el.TryGetCurrentPattern(WindowPattern.Pattern, out pat))
                    {
                        ((WindowPattern)pat).Close();
                        return ActionOk();
                    }
                    return ActionFalse();
                }
            }
            throw new CuaProtocolFailure("UNSUPPORTED_ACTION", "Unsupported UIA Pattern.Action: " + action);
        }

        private static object HandleSetValue(ConnectionState state, Dictionary<string, object> p)
        {
            SnapshotRecord snap;
            string elId;
            AutomationElement el = RequireElement(state, p, out snap, out elId);
            string val = p.ContainsKey("value") && p["value"] != null ? Convert.ToString(p["value"]) : "";
            return SetElementTextValue(el, snap.ElementWindows[elId], val);
        }

        private static object SetElementTextValue(AutomationElement el, IntPtr fallbackHwnd, string text)
        {
            object pat;
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat))
            {
                ((ValuePattern)pat).SetValue(text ?? "");
                return ActionOk();
            }
            int nh = 0;
            try { nh = el.Current.NativeWindowHandle; } catch { }
            IntPtr hw = nh != 0 ? new IntPtr(nh) : fallbackHwnd;
            if (hw != IntPtr.Zero)
            {
                IntPtr res;
                if (Win32Api.SendMessageTimeoutW(hw, Win32Api.WM_SETTEXT, IntPtr.Zero, text ?? "", Win32Api.SMTO_ABORTIFHUNG, 1500, out res) != IntPtr.Zero)
                {
                    return ActionOk();
                }
            }
            return ActionFalse();
        }

        private static object HandleSelectText(ConnectionState state, Dictionary<string, object> p)
        {
            SnapshotRecord snap;
            string elId;
            AutomationElement el = RequireElement(state, p, out snap, out elId);
            string needle = GetStr(p, "text") ?? "";
            string selType = GetStr(p, "selectionType") ?? "text";

            object vp;
            string fullText = null;
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vp))
            {
                try { fullText = ((ValuePattern)vp).Current.Value; } catch { }
            }
            int nh = 0;
            try { nh = el.Current.NativeWindowHandle; } catch { }
            IntPtr hw = nh != 0 ? new IntPtr(nh) : snap.ElementWindows[elId];

            if (!string.IsNullOrEmpty(fullText) && hw != IntPtr.Zero)
            {
                int idx = fullText.IndexOf(needle, StringComparison.Ordinal);
                if (idx >= 0)
                {
                    int start = selType == "cursor_after" ? idx + needle.Length : idx;
                    int end = selType == "cursor_before" ? idx : idx + needle.Length;
                    IntPtr res;
                    Win32Api.SendMessageTimeoutW(hw, Win32Api.EM_SETSEL, new IntPtr(start), new IntPtr(end), Win32Api.SMTO_ABORTIFHUNG, 1000, out res);
                    return ActionOk();
                }
            }
            return ActionFalse();
        }

        // ==================== SCREENSHOT: PRINTWINDOW(2) С ВАЛИДАЦИЕЙ 0x5A/0xA5 ====================

        private static byte[] GrabWindowPass(IntPtr hWnd, int w, int h, uint flags, byte marker, out bool ok)
        {
            ok = false;
            IntPtr hdc = Win32Api.CreateCompatibleDC(IntPtr.Zero);
            if (hdc == IntPtr.Zero) return null;
            try
            {
                var bmi = new Win32Api.BITMAPINFO();
                bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(Win32Api.BITMAPINFOHEADER));
                bmi.bmiHeader.biWidth = w;
                bmi.bmiHeader.biHeight = -h;
                bmi.bmiHeader.biPlanes = 1;
                bmi.bmiHeader.biBitCount = 32;

                IntPtr bits;
                IntPtr dib = Win32Api.CreateDIBSection(hdc, ref bmi, 0, out bits, IntPtr.Zero, 0);
                if (dib == IntPtr.Zero || bits == IntPtr.Zero)
                {
                    if (dib != IntPtr.Zero) Win32Api.DeleteObject(dib);
                    return null;
                }
                try
                {
                    int len = w * h * 4;
                    byte[] buf = new byte[len];
                    for (int i = 0; i < len; i++) buf[i] = marker;
                    Marshal.Copy(buf, 0, bits, len);
                    IntPtr old = Win32Api.SelectObject(hdc, dib);
                    try
                    {
                        ok = Win32Api.PrintWindow(hWnd, hdc, flags);
                    }
                    finally
                    {
                        Win32Api.SelectObject(hdc, old);
                    }
                    Marshal.Copy(bits, buf, 0, len);
                    return buf;
                }
                finally
                {
                    Win32Api.DeleteObject(dib);
                }
            }
            finally
            {
                Win32Api.DeleteDC(hdc);
            }
        }

        private static void MeasureBuffer(byte[] p1, byte[] p2, int w, int h, out double paintedPct, out int uniqueColors)
        {
            paintedPct = 0;
            uniqueColors = 0;
            if (p1 == null || p2 == null || w <= 8 || h <= 8) return;
            int total = 0, painted = 0;
            var cols = new HashSet<int>();
            int sx = Math.Max(1, w / 90);
            int sy = Math.Max(1, h / 90);
            for (int y = 4; y < h - 4; y += sy)
            {
                int row = y * w * 4;
                for (int x = 4; x < w - 4; x += sx)
                {
                    int i = row + x * 4;
                    total++;
                    bool raw = (p1[i] == 0x5A && p1[i + 1] == 0x5A && p1[i + 2] == 0x5A) &&
                               (p2[i] == 0xA5 && p2[i + 1] == 0xA5 && p2[i + 2] == 0xA5);
                    if (!raw)
                    {
                        painted++;
                        if (cols.Count < 4096) cols.Add((p1[i + 2] << 16) | (p1[i + 1] << 8) | p1[i]);
                    }
                }
            }
            paintedPct = 100.0 * painted / Math.Max(1, total);
            uniqueColors = cols.Count;
        }

        private static object HandleScreenshot(ConnectionState state, Dictionary<string, object> p, int wtsState)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            RawWinInfo win = RequireAppWindow(app, winId);
            IntPtr hWnd = win.Hwnd;

            if (Win32Api.IsIconic(hWnd))
            {
                Win32Api.ShowWindow(hWnd, Win32Api.SW_SHOWNOACTIVATE);
                for (int i = 0; i < 6 && Win32Api.IsIconic(hWnd); i++) Thread.Sleep(50);
                if (Win32Api.IsIconic(hWnd))
                {
                    throw new CuaProtocolFailure("WINDOW_MINIMIZED", "The target window is minimized in the taskbar; call window.show() first.");
                }
                Thread.Sleep(120);
            }

            IntPtr pingRes;
            if (Win32Api.SendMessageTimeoutW(hWnd, Win32Api.WM_NULL, IntPtr.Zero, IntPtr.Zero, Win32Api.SMTO_ABORTIFHUNG, 1500, out pingRes) == IntPtr.Zero)
            {
                int err = Marshal.GetLastWin32Error();
                if (err == 1460) throw new CuaProtocolFailure("WINDOW_UNRESPONSIVE", "The target window UI thread is unresponsive.");
            }

            // Читаем физические координаты окна в Per-Monitor DPI Aware V2 контексте потока
            Win32Api.RECT visPhys = GetVisibleWindowBounds(hWnd);
            Win32Api.RECT wrPhys;
            if (!Win32Api.GetWindowRect(hWnd, out wrPhys) || wrPhys.Width <= 0 || wrPhys.Height <= 0 || visPhys.Width <= 0 || visPhys.Height <= 0)
            {
                throw new CuaProtocolFailure("WINDOW_CHANGED", "Window geometry is empty or unavailable.");
            }

            IntPtr prevDpi = IntPtr.Zero;
            try
            {
                IntPtr wCtx = Win32Api.GetWindowDpiAwarenessContext(hWnd);
                if (wCtx == IntPtr.Zero) wCtx = new IntPtr(-4);
                prevDpi = Win32Api.SetThreadDpiAwarenessContext(wCtx);
            }
            catch { }

            try
            {
                // В контексте самого окна GetWindowRect возвращает именно тот размер буфера, в который рисует PrintWindow
                Win32Api.RECT wrCapture;
                if (!Win32Api.GetWindowRect(hWnd, out wrCapture) || wrCapture.Width <= 0 || wrCapture.Height <= 0)
                {
                    wrCapture = wrPhys;
                }

                bool ok1, ok2;
                byte[] p1 = GrabWindowPass(hWnd, wrCapture.Width, wrCapture.Height, Win32Api.PW_RENDERFULLCONTENT, 0x5A, out ok1);
                byte[] p2 = GrabWindowPass(hWnd, wrCapture.Width, wrCapture.Height, Win32Api.PW_RENDERFULLCONTENT, 0xA5, out ok2);
                double paintedPct;
                int uniqueColors;
                MeasureBuffer(p1, p2, wrCapture.Width, wrCapture.Height, out paintedPct, out uniqueColors);

                if (!ok1 || paintedPct < 5.0)
                {
                    bool f0ok1, f0ok2;
                    byte[] f0p1 = GrabWindowPass(hWnd, wrCapture.Width, wrCapture.Height, 0, 0x5A, out f0ok1);
                    byte[] f0p2 = GrabWindowPass(hWnd, wrCapture.Width, wrCapture.Height, 0, 0xA5, out f0ok2);
                    double f0Pct;
                    int f0Cols;
                    MeasureBuffer(f0p1, f0p2, wrCapture.Width, wrCapture.Height, out f0Pct, out f0Cols);
                    if (f0ok1 && f0Pct > paintedPct)
                    {
                        p1 = f0p1;
                        ok1 = true;
                        paintedPct = f0Pct;
                        uniqueColors = f0Cols;
                    }
                }

                if (!ok1 || p1 == null || paintedPct < 5.0)
                {
                    throw new CuaProtocolFailure("CAPTURE_EMPTY", "PrintWindow returned an unpainted frame for window " + winId);
                }

                if (uniqueColors <= 1 && wtsState == Win32Api.WTS_DISCONNECTED)
                {
                    string cls = GetWindowClass(hWnd);
                    if (cls.IndexOf("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        cls.IndexOf("YandexBrowser_WidgetWin", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        throw new CuaProtocolFailure(
                            "SWAPCHAIN_SUSPENDED",
                            "Chromium GPU SwapChain is suspended in WTSDisconnected session (solid frame). Use headless/CDP browser automation.");
                    }
                }

                // Пропорциональный перевод видимой области DWM (без невидимых 7px теней) в систему координат буфера wrCapture
                double scaleX = (double)wrCapture.Width / (double)wrPhys.Width;
                double scaleY = (double)wrCapture.Height / (double)wrPhys.Height;

                int srcOffX = (int)Math.Round((visPhys.Left - wrPhys.Left) * scaleX);
                int srcOffY = (int)Math.Round((visPhys.Top - wrPhys.Top) * scaleY);
                int srcCropW = Math.Max(1, Math.Min(wrCapture.Width - Math.Max(0, srcOffX), (int)Math.Round(visPhys.Width * scaleX)));
                int srcCropH = Math.Max(1, Math.Min(wrCapture.Height - Math.Max(0, srcOffY), (int)Math.Round(visPhys.Height * scaleY)));

                for (int i = 3; i < p1.Length; i += 4) p1[i] = 255;

                int targetW = visPhys.Width;
                int targetH = visPhys.Height;
                byte[] pngBytes;

                using (Bitmap rawBmp = new Bitmap(wrCapture.Width, wrCapture.Height, PixelFormat.Format32bppArgb))
                {
                    BitmapData rbd = rawBmp.LockBits(new Rectangle(0, 0, wrCapture.Width, wrCapture.Height), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                    try
                    {
                        int rb = wrCapture.Width * 4;
                        if (rbd.Stride == rb) Marshal.Copy(p1, 0, rbd.Scan0, p1.Length);
                        else
                        {
                            for (int y = 0; y < wrCapture.Height; y++)
                                Marshal.Copy(p1, y * rb, new IntPtr(rbd.Scan0.ToInt64() + (long)y * rbd.Stride), rb);
                        }
                    }
                    finally
                    {
                        rawBmp.UnlockBits(rbd);
                    }

                    using (Bitmap outBmp = new Bitmap(targetW, targetH, PixelFormat.Format32bppArgb))
                    {
                        using (Graphics g = Graphics.FromImage(outBmp))
                        {
                            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                            g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
                            g.DrawImage(
                                rawBmp,
                                new Rectangle(0, 0, targetW, targetH),
                                new Rectangle(Math.Max(0, srcOffX), Math.Max(0, srcOffY), srcCropW, srcCropH),
                                GraphicsUnit.Pixel);
                        }
                        using (MemoryStream ms = new MemoryStream())
                        {
                            outBmp.Save(ms, ImageFormat.Png);
                            pngBytes = ms.ToArray();
                        }
                    }
                }

                long b64Len = ((pngBytes.LongLength + 2L) / 3L) * 4L;
                if (b64Len > state.MaxResponseBytes)
                {
                    throw new CuaProtocolFailure("NATIVE_RESPONSE_LIMIT", "Screenshot exceeds configured maxResponseBytes.");
                }

                return new Dictionary<string, object>
                {
                    { "mimeType", "image/png" },
                    { "data", Convert.ToBase64String(pngBytes) },
                    { "pixelWidth", targetW },
                    { "pixelHeight", targetH },
                    { "windowId", winId },
                    { "bounds", SerializeBounds(visPhys) },
                    { "coordinateSpace", "window-pixels" }
                };
            }
            finally
            {
                if (prevDpi != IntPtr.Zero)
                {
                    try { Win32Api.SetThreadDpiAwarenessContext(prevDpi); } catch { }
                }
            }
        }

        // ==================== ФОНОВЫЙ ВВОД МЫШИ И КЛАВИАТУРЫ (POSTMESSAGE) ====================

        private static void ResolveTargetPoint(
            ConnectionState state,
            AppRecord app,
            Dictionary<string, object> p,
            out RawWinInfo win,
            out IntPtr childHwnd,
            out int screenX,
            out int screenY,
            out int clientX,
            out int clientY)
        {
            string elId = GetStr(p, "elementId");
            string winId = GetStr(p, "windowId");

            if (!string.IsNullOrEmpty(elId))
            {
                SnapshotRecord snap;
                string resolvedElId;
                RequireElement(state, p, out snap, out resolvedElId);
                Point center;
                if (!snap.ElementCenters.TryGetValue(resolvedElId, out center))
                {
                    throw new CuaProtocolFailure("ELEMENT_OFFSCREEN", "Element has no clickable bounding rectangle; prefer invoke(elementId).");
                }
                win = !string.IsNullOrEmpty(winId)
                    ? RequireAppWindow(app, winId)
                    : RequireAppWindow(app, FormatWindowId(snap.ScopeHwnd));
                screenX = center.X;
                screenY = center.Y;
            }
            else
            {
                win = RequireAppWindow(app, winId);
                double rx = GetDouble(p, "x", 0);
                double ry = GetDouble(p, "y", 0);
                screenX = win.Bounds.Left + (int)Math.Round(rx);
                screenY = win.Bounds.Top + (int)Math.Round(ry);
            }

            childHwnd = FindDeepestChild(win.Hwnd, screenX, screenY);
            var cpt = new Win32Api.POINT { X = screenX, Y = screenY };
            Win32Api.ScreenToClient(childHwnd, ref cpt);
            clientX = cpt.X;
            clientY = cpt.Y;
        }

        private static IntPtr FindDeepestChild(IntPtr root, int screenX, int screenY)
        {
            IntPtr cur = root;
            for (int i = 0; i < 32; i++)
            {
                var pt = new Win32Api.POINT { X = screenX, Y = screenY };
                if (!Win32Api.ScreenToClient(cur, ref pt)) break;
                IntPtr ch = Win32Api.ChildWindowFromPointEx(cur, pt, Win32Api.CWP_SKIPINVISIBLE | Win32Api.CWP_SKIPDISABLED | Win32Api.CWP_SKIPTRANSPARENT);
                if (ch == IntPtr.Zero || ch == cur) break;
                cur = ch;
            }
            return cur;
        }

        private static IntPtr PackLParam(int x, int y)
        {
            return new IntPtr(((y & 0xFFFF) << 16) | (x & 0xFFFF));
        }

        private static object HandleMouseMove(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            RawWinInfo win;
            IntPtr child;
            int sx, sy, cx, cy;
            ResolveTargetPoint(state, app, p, out win, out child, out sx, out sy, out cx, out cy);
            Win32Api.PostMessageW(child, Win32Api.WM_MOUSEMOVE, IntPtr.Zero, PackLParam(cx, cy));
            return new Dictionary<string, object>
            {
                { "dispatched", true },
                { "foregroundChanged", null },
                { "hoverRoute", "window-message" },
                { "systemPointerMoved", false }
            };
        }

        private static object HandleToggleMouse(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            RawWinInfo win = RequireAppWindow(app, winId);
            string button = GetStr(p, "mouseButton") ?? "left";
            string dir = GetStr(p, "direction") ?? "down";

            int cx = Math.Max(4, win.Bounds.Width / 2);
            int cy = Math.Max(4, win.Bounds.Height / 2);
            IntPtr target = win.Hwnd;

            if (dir == "down")
            {
                uint msg = button == "right" ? Win32Api.WM_RBUTTONDOWN : (button == "middle" ? Win32Api.WM_MBUTTONDOWN : Win32Api.WM_LBUTTONDOWN);
                uint mk = button == "right" ? Win32Api.MK_RBUTTON : (button == "middle" ? Win32Api.MK_MBUTTON : Win32Api.MK_LBUTTON);
                Win32Api.PostMessageW(target, msg, new IntPtr(mk), PackLParam(cx, cy));
                state.HeldInputs.Add(new HeldInputRecord
                {
                    Kind = "mouse",
                    AppHandle = app.AppHandle,
                    WindowId = winId,
                    TargetHwnd = target,
                    MouseButton = button,
                    ClientX = cx,
                    ClientY = cy
                });
            }
            else
            {
                var held = state.HeldInputs.FindLast(h => h.Kind == "mouse" && h.WindowId == winId && h.MouseButton == button);
                if (held != null)
                {
                    target = held.TargetHwnd;
                    cx = held.ClientX;
                    cy = held.ClientY;
                    state.HeldInputs.Remove(held);
                }
                uint msg = button == "right" ? Win32Api.WM_RBUTTONUP : (button == "middle" ? Win32Api.WM_MBUTTONUP : Win32Api.WM_LBUTTONUP);
                Win32Api.PostMessageW(target, msg, IntPtr.Zero, PackLParam(cx, cy));
            }
            return ActionOk();
        }

        private static object HandleClick(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            RawWinInfo win;
            IntPtr child;
            int sx, sy, cx, cy;
            ResolveTargetPoint(state, app, p, out win, out child, out sx, out sy, out cx, out cy);

            string button = GetStr(p, "mouseButton") ?? "left";
            int count = GetInt(p, "clickCount", 1);
            int holdMs = Math.Min(state.MaxClickHoldMs, Math.Max(0, GetInt(p, "holdMs", 0)));

            uint downMsg = button == "right" ? Win32Api.WM_RBUTTONDOWN : (button == "middle" ? Win32Api.WM_MBUTTONDOWN : Win32Api.WM_LBUTTONDOWN);
            uint upMsg = button == "right" ? Win32Api.WM_RBUTTONUP : (button == "middle" ? Win32Api.WM_MBUTTONUP : Win32Api.WM_LBUTTONUP);
            uint mk = button == "right" ? Win32Api.MK_RBUTTON : (button == "middle" ? Win32Api.MK_MBUTTON : Win32Api.MK_LBUTTON);

            IntPtr lp = PackLParam(cx, cy);
            Win32Api.PostMessageW(child, Win32Api.WM_MOUSEMOVE, IntPtr.Zero, lp);
            Win32Api.PostMessageW(child, downMsg, new IntPtr(mk), lp);
            if (holdMs > 0) Thread.Sleep(holdMs);
            Win32Api.PostMessageW(child, upMsg, IntPtr.Zero, lp);

            if (count == 2 && button == "left")
            {
                Thread.Sleep(30);
                Win32Api.PostMessageW(child, Win32Api.WM_LBUTTONDBLCLK, new IntPtr(Win32Api.MK_LBUTTON), lp);
                if (holdMs > 0) Thread.Sleep(holdMs);
                Win32Api.PostMessageW(child, Win32Api.WM_LBUTTONUP, IntPtr.Zero, lp);
            }
            return ActionOk();
        }

        private static object HandleDrag(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            RawWinInfo win = RequireAppWindow(app, winId);
            string button = GetStr(p, "mouseButton") ?? "left";
            int steps = Math.Max(2, GetInt(p, "steps", 12));
            int durationMs = Math.Max(10, GetInt(p, "durationMs", 200));

            int sx1 = win.Bounds.Left + (int)Math.Round(GetDouble(p, "fromX", 0));
            int sy1 = win.Bounds.Top + (int)Math.Round(GetDouble(p, "fromY", 0));
            int sx2 = win.Bounds.Left + (int)Math.Round(GetDouble(p, "toX", 0));
            int sy2 = win.Bounds.Top + (int)Math.Round(GetDouble(p, "toY", 0));

            IntPtr child = FindDeepestChild(win.Hwnd, sx1, sy1);
            uint downMsg = button == "right" ? Win32Api.WM_RBUTTONDOWN : (button == "middle" ? Win32Api.WM_MBUTTONDOWN : Win32Api.WM_LBUTTONDOWN);
            uint upMsg = button == "right" ? Win32Api.WM_RBUTTONUP : (button == "middle" ? Win32Api.WM_MBUTTONUP : Win32Api.WM_LBUTTONUP);
            uint mk = button == "right" ? Win32Api.MK_RBUTTON : (button == "middle" ? Win32Api.MK_MBUTTON : Win32Api.MK_LBUTTON);

            var pt1 = new Win32Api.POINT { X = sx1, Y = sy1 };
            Win32Api.ScreenToClient(child, ref pt1);
            Win32Api.PostMessageW(child, Win32Api.WM_MOUSEMOVE, IntPtr.Zero, PackLParam(pt1.X, pt1.Y));
            Win32Api.PostMessageW(child, downMsg, new IntPtr(mk), PackLParam(pt1.X, pt1.Y));

            int stepSleep = Math.Max(5, durationMs / steps);
            for (int i = 1; i <= steps; i++)
            {
                Thread.Sleep(stepSleep);
                int mx = sx1 + (sx2 - sx1) * i / steps;
                int my = sy1 + (sy2 - sy1) * i / steps;
                var mpt = new Win32Api.POINT { X = mx, Y = my };
                Win32Api.ScreenToClient(child, ref mpt);
                Win32Api.PostMessageW(child, Win32Api.WM_MOUSEMOVE, new IntPtr(mk), PackLParam(mpt.X, mpt.Y));
            }

            var pt2 = new Win32Api.POINT { X = sx2, Y = sy2 };
            Win32Api.ScreenToClient(child, ref pt2);
            Win32Api.PostMessageW(child, upMsg, IntPtr.Zero, PackLParam(pt2.X, pt2.Y));
            return ActionOk();
        }

        private static object HandleScroll(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            RawWinInfo win = RequireAppWindow(app, winId);
            int sx = win.Bounds.Left + (int)Math.Round(GetDouble(p, "x", win.Bounds.Width / 2.0));
            int sy = win.Bounds.Top + (int)Math.Round(GetDouble(p, "y", win.Bounds.Height / 2.0));
            int dx = GetInt(p, "deltaLinesX", 0);
            int dy = GetInt(p, "deltaLinesY", 0);

            IntPtr child = FindDeepestChild(win.Hwnd, sx, sy);
            IntPtr lp = PackLParam(sx, sy);
            if (dy != 0)
            {
                short wd = (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, dy * 120));
                Win32Api.PostMessageW(child, Win32Api.WM_MOUSEWHEEL, new IntPtr(((int)(ushort)wd) << 16), lp);
            }
            if (dx != 0)
            {
                short wd = (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, -dx * 120));
                Win32Api.PostMessageW(child, Win32Api.WM_MOUSEHWHEEL, new IntPtr(((int)(ushort)wd) << 16), lp);
            }
            return ActionOk();
        }

        private static IntPtr ResolveKeyboardRecipient(IntPtr topHwnd)
        {
            try
            {
                AutomationElement root = AutomationElement.FromHandle(topHwnd);
                AutomationElement focused = AutomationElement.FocusedElement;
                if (focused != null && root != null)
                {
                    uint fPid = (uint)focused.Current.ProcessId;
                    uint wPid;
                    Win32Api.GetWindowThreadProcessId(topHwnd, out wPid);
                    if (fPid == wPid && focused.Current.NativeWindowHandle != 0)
                    {
                        return new IntPtr(focused.Current.NativeWindowHandle);
                    }
                }
            }
            catch { }
            return topHwnd;
        }

        private static object HandleTypeText(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            RawWinInfo win = RequireAppWindow(app, winId);
            string text = GetStr(p, "text") ?? "";
            IntPtr target = ResolveKeyboardRecipient(win.Hwnd);

            foreach (char ch in text)
            {
                if (ch == '\r') continue;
                if (ch == '\n')
                {
                    PostKeyClick(target, 0x0D);
                }
                else
                {
                    Win32Api.PostMessageW(target, Win32Api.WM_CHAR, new IntPtr((int)ch), new IntPtr(1));
                }
            }
            return ActionOk();
        }

        private static object HandlePaste(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            RawWinInfo win = RequireAppWindow(app, winId);
            string text = GetStr(p, "text") ?? "";
            string fmt = GetStr(p, "format") ?? "text";

            if (fmt == "html") Clipboard.SetText(text, TextDataFormat.Html);
            else Clipboard.SetText(text, TextDataFormat.UnicodeText);

            IntPtr target = ResolveKeyboardRecipient(win.Hwnd);
            Win32Api.PostMessageW(target, Win32Api.WM_PASTE, IntPtr.Zero, IntPtr.Zero);
            // На случай контролов, слушающих только Ctrl+V
            PostKeyDown(target, 0x11);
            PostKeyClick(target, 0x56);
            PostKeyUp(target, 0x11);
            return ActionOk();
        }

        private static object HandlePressKey(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            RawWinInfo win = RequireAppWindow(app, winId);
            string keyName = GetStr(p, "key") ?? "";
            var mods = GetStrList(p, "modifiers");

            char printableChar;
            int vk = ResolveVirtualKey(keyName, out printableChar);
            IntPtr target = ResolveKeyboardRecipient(win.Hwnd);

            var modVks = new List<int>();
            foreach (string m in mods)
            {
                int mvk = ResolveModifierVk(m);
                if (mvk != 0)
                {
                    modVks.Add(mvk);
                    PostKeyDown(target, mvk);
                }
            }

            if (vk != 0)
            {
                PostKeyDown(target, vk);
                if (modVks.Count == 0 && printableChar != '\0')
                {
                    Win32Api.PostMessageW(target, Win32Api.WM_CHAR, new IntPtr((int)printableChar), new IntPtr(1));
                }
                PostKeyUp(target, vk);
            }
            else if (printableChar != '\0')
            {
                Win32Api.PostMessageW(target, Win32Api.WM_CHAR, new IntPtr((int)printableChar), new IntPtr(1));
            }
            else
            {
                throw new CuaProtocolFailure("INVALID_ARGUMENT", "Unknown key name: " + keyName);
            }

            for (int i = modVks.Count - 1; i >= 0; i--)
            {
                PostKeyUp(target, modVks[i]);
            }
            return ActionOk();
        }

        private static object HandleSendKeyEvent(ConnectionState state, Dictionary<string, object> p)
        {
            AppRecord app = RequireApp(state, p);
            string winId = GetStr(p, "windowId");
            RawWinInfo win = RequireAppWindow(app, winId);
            string keyName = GetStr(p, "key") ?? "";
            string dir = GetStr(p, "direction") ?? "down";

            char ch;
            int vk = ResolveModifierVk(keyName);
            if (vk == 0) vk = ResolveVirtualKey(keyName, out ch);
            if (vk == 0) throw new CuaProtocolFailure("INVALID_ARGUMENT", "Unknown key name: " + keyName);

            IntPtr target = ResolveKeyboardRecipient(win.Hwnd);
            if (dir == "down")
            {
                PostKeyDown(target, vk);
                state.HeldInputs.Add(new HeldInputRecord
                {
                    Kind = "key",
                    AppHandle = app.AppHandle,
                    WindowId = winId,
                    TargetHwnd = target,
                    KeyName = keyName,
                    VkCode = vk
                });
            }
            else
            {
                var held = state.HeldInputs.FindLast(h => h.Kind == "key" && h.WindowId == winId &&
                    string.Equals(h.KeyName, keyName, StringComparison.OrdinalIgnoreCase));
                if (held != null)
                {
                    target = held.TargetHwnd;
                    state.HeldInputs.Remove(held);
                }
                PostKeyUp(target, vk);
            }
            return ActionOk();
        }

        private static void PostKeyDown(IntPtr hwnd, int vk)
        {
            uint scan = Win32Api.MapVirtualKeyW((uint)vk, 0);
            uint lp = 1u | (scan << 16);
            Win32Api.PostMessageW(hwnd, Win32Api.WM_KEYDOWN, new IntPtr(vk), new IntPtr(unchecked((int)lp)));
        }

        private static void PostKeyUp(IntPtr hwnd, int vk)
        {
            uint scan = Win32Api.MapVirtualKeyW((uint)vk, 0);
            uint lp = 1u | (scan << 16) | 0xC0000000u;
            Win32Api.PostMessageW(hwnd, Win32Api.WM_KEYUP, new IntPtr(vk), new IntPtr(unchecked((int)lp)));
        }

        private static void PostKeyClick(IntPtr hwnd, int vk)
        {
            PostKeyDown(hwnd, vk);
            PostKeyUp(hwnd, vk);
        }

        private static int ResolveModifierVk(string mod)
        {
            if (string.IsNullOrEmpty(mod)) return 0;
            switch (mod.ToLowerInvariant())
            {
                case "ctrl":
                case "control": return 0x11;
                case "alt":
                case "option": return 0x12;
                case "shift": return 0x10;
                case "win":
                case "command": return 0x5B;
                default: return 0;
            }
        }

        private static int ResolveVirtualKey(string key, out char printable)
        {
            printable = '\0';
            if (string.IsNullOrEmpty(key)) return 0;
            if (key.Length == 1)
            {
                char c = key[0];
                printable = c;
                if (c >= 'a' && c <= 'z') return (int)char.ToUpperInvariant(c);
                if (c >= 'A' && c <= 'Z') return (int)c;
                if (c >= '0' && c <= '9') return (int)c;
                if (c == ' ') return 0x20;
                return 0;
            }
            switch (key.ToLowerInvariant())
            {
                case "enter":
                case "return": return 0x0D;
                case "tab": return 0x09;
                case "escape":
                case "esc": return 0x1B;
                case "space": printable = ' '; return 0x20;
                case "backspace": return 0x08;
                case "delete":
                case "del": return 0x2E;
                case "insert": return 0x2D;
                case "home": return 0x24;
                case "end": return 0x23;
                case "pageup": return 0x21;
                case "pagedown": return 0x22;
                case "up":
                case "arrowup": return 0x26;
                case "down":
                case "arrowdown": return 0x28;
                case "left":
                case "arrowleft": return 0x25;
                case "right":
                case "arrowright": return 0x27;
                case "f1": return 0x70;
                case "f2": return 0x71;
                case "f3": return 0x72;
                case "f4": return 0x73;
                case "f5": return 0x74;
                case "f6": return 0x75;
                case "f7": return 0x76;
                case "f8": return 0x77;
                case "f9": return 0x78;
                case "f10": return 0x79;
                case "f11": return 0x7A;
                case "f12": return 0x7B;
                default: return 0;
            }
        }

        private static object[] FormatHeldInputs(ConnectionState state)
        {
            var list = new List<object>();
            foreach (var h in state.HeldInputs)
            {
                if (h.Kind == "key")
                {
                    list.Add(new Dictionary<string, object>
                    {
                        { "kind", "key" },
                        { "appHandle", h.AppHandle },
                        { "windowId", h.WindowId },
                        { "key", h.KeyName },
                        { "mode", "window" }
                    });
                }
                else
                {
                    list.Add(new Dictionary<string, object>
                    {
                        { "kind", "mouse" },
                        { "appHandle", h.AppHandle },
                        { "windowId", h.WindowId },
                        { "button", h.MouseButton },
                        { "mode", "window" }
                    });
                }
            }
            return list.ToArray();
        }

        private static object[] ReleaseAllHeldInputs(ConnectionState state)
        {
            var snapshot = FormatHeldInputs(state);
            for (int i = state.HeldInputs.Count - 1; i >= 0; i--)
            {
                var h = state.HeldInputs[i];
                try
                {
                    if (h.Kind == "key")
                    {
                        PostKeyUp(h.TargetHwnd, h.VkCode);
                    }
                    else
                    {
                        uint msg = h.MouseButton == "right" ? Win32Api.WM_RBUTTONUP : (h.MouseButton == "middle" ? Win32Api.WM_MBUTTONUP : Win32Api.WM_LBUTTONUP);
                        Win32Api.PostMessageW(h.TargetHwnd, msg, IntPtr.Zero, PackLParam(h.ClientX, h.ClientY));
                    }
                }
                catch { }
            }
            state.HeldInputs.Clear();
            return snapshot;
        }

        // ==================== ИКОНКИ И ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ====================

        private static object HandleApplicationIcons(Dictionary<string, object> p)
        {
            var map = new Dictionary<string, object>();
            var paths = GetStrList(p, "paths");
            foreach (string path in paths)
            {
                string uri = TryExtractIconDataUri(path);
                if (uri != null) map[path] = uri;
            }
            return map;
        }

        private static string TryExtractIconDataUri(string exePath)
        {
            if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath)) return null;
            try
            {
                using (Icon ico = Icon.ExtractAssociatedIcon(exePath))
                {
                    if (ico == null) return null;
                    using (Bitmap bmp = new Bitmap(32, 32, PixelFormat.Format32bppArgb))
                    {
                        using (Graphics g = Graphics.FromImage(bmp))
                        {
                            g.Clear(Color.Transparent);
                            g.DrawIcon(ico, new Rectangle(0, 0, 32, 32));
                        }
                        using (MemoryStream ms = new MemoryStream())
                        {
                            bmp.Save(ms, ImageFormat.Png);
                            byte[] bytes = ms.ToArray();
                            if (bytes.Length > 40000) return null;
                            return "data:image/png;base64," + Convert.ToBase64String(bytes);
                        }
                    }
                }
            }
            catch
            {
                return null;
            }
        }

        private static AppRecord RequireApp(ConnectionState state, Dictionary<string, object> p)
        {
            string h = GetStr(p, "appHandle");
            AppRecord app;
            if (string.IsNullOrEmpty(h) || !state.Apps.TryGetValue(h, out app))
            {
                throw new CuaProtocolFailure("INVALID_HANDLE", "Unknown or expired appHandle; call cua.getApp() first.");
            }
            return app;
        }

        private static Dictionary<string, object> ActionOk()
        {
            return new Dictionary<string, object> { { "dispatched", true }, { "foregroundChanged", null } };
        }

        private static Dictionary<string, object> ActionFalse()
        {
            return new Dictionary<string, object> { { "dispatched", false }, { "foregroundChanged", null } };
        }

        private static string SanitizeInline(string s, int maxLen)
        {
            string clean = s.Replace("\r", " ").Replace("\n", " ").Replace("\"", "'").Trim();
            if (clean.Length > maxLen) clean = clean.Substring(0, maxLen) + "...";
            return clean;
        }

        private static string AssemblyPath()
        {
            return typeof(Program).Assembly.Location;
        }

        private static string GetArg(string[] args, string key)
        {
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], key, StringComparison.Ordinal)) return args[i + 1];
            }
            return null;
        }

        private static int ParseIntArg(string[] args, string key, int defVal)
        {
            string v = GetArg(args, key);
            int res;
            return (!string.IsNullOrEmpty(v) && int.TryParse(v, NumberStyles.Integer, CultureInfo.InvariantCulture, out res)) ? res : defVal;
        }

        private static string ComputeFileSha256(string path)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(path))
            {
                return BytesToHex(sha.ComputeHash(fs));
            }
        }

        private static string ComputeSha256Hex(string text)
        {
            using (var sha = SHA256.Create())
            {
                return BytesToHex(sha.ComputeHash(Encoding.UTF8.GetBytes(text)));
            }
        }

        private static string BytesToHex(byte[] bytes)
        {
            StringBuilder sb = new StringBuilder(bytes.Length * 2);
            foreach (byte b in bytes) sb.Append(b.ToString("x2", CultureInfo.InvariantCulture));
            return sb.ToString();
        }

        private static JavaScriptSerializer NewJson()
        {
            return new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 64 };
        }

        private static string ToJson(object value)
        {
            return NewJson().Serialize(value);
        }

        private static Dictionary<string, object> ParseJsonObj(string json)
        {
            return NewJson().Deserialize<Dictionary<string, object>>(json);
        }

        private static string GetStr(Dictionary<string, object> d, string k)
        {
            object v;
            return (d != null && d.TryGetValue(k, out v) && v != null) ? Convert.ToString(v, CultureInfo.InvariantCulture) : null;
        }

        private static int GetInt(Dictionary<string, object> d, string k, int defVal)
        {
            object v;
            if (d == null || !d.TryGetValue(k, out v) || v == null) return defVal;
            try { return Convert.ToInt32(v, CultureInfo.InvariantCulture); } catch { return defVal; }
        }

        private static double GetDouble(Dictionary<string, object> d, string k, double defVal)
        {
            object v;
            if (d == null || !d.TryGetValue(k, out v) || v == null) return defVal;
            try { return Convert.ToDouble(v, CultureInfo.InvariantCulture); } catch { return defVal; }
        }

        private static bool GetBool(Dictionary<string, object> d, string k, bool defVal)
        {
            object v;
            if (d == null || !d.TryGetValue(k, out v) || v == null) return defVal;
            try { return Convert.ToBoolean(v, CultureInfo.InvariantCulture); } catch { return defVal; }
        }

        private static Dictionary<string, object> GetDict(Dictionary<string, object> d, string k)
        {
            object v;
            if (d != null && d.TryGetValue(k, out v)) return v as Dictionary<string, object>;
            return null;
        }

        private static List<string> GetStrList(Dictionary<string, object> d, string k)
        {
            var res = new List<string>();
            object v;
            if (d != null && d.TryGetValue(k, out v) && v is IEnumerable && !(v is string))
            {
                foreach (object item in (IEnumerable)v)
                {
                    if (item != null) res.Add(Convert.ToString(item, CultureInfo.InvariantCulture));
                }
            }
            return res;
        }

        private static async Task<string> ReadLineUtf8Async(Stream stream, int maxBytes, CancellationToken token)
        {
            MemoryStream ms = new MemoryStream();
            byte[] one = new byte[1];
            while (true)
            {
                int n = await stream.ReadAsync(one, 0, 1, token);
                if (n == 0)
                {
                    return ms.Length == 0 ? null : Encoding.UTF8.GetString(ms.ToArray());
                }
                byte b = one[0];
                if (b == (byte)'\n') break;
                if (b != (byte)'\r')
                {
                    ms.WriteByte(b);
                    if (ms.Length > maxBytes) throw new CuaProtocolFailure("NATIVE_REQUEST_LIMIT", "Incoming frame exceeded maxBytes");
                }
            }
            return Encoding.UTF8.GetString(ms.ToArray());
        }

        private static async Task WriteJsonLineAsync(Stream stream, SemaphoreSlim gate, object payload)
        {
            byte[] data = Encoding.UTF8.GetBytes(ToJson(payload) + "\n");
            await gate.WaitAsync();
            try
            {
                await stream.WriteAsync(data, 0, data.Length);
                await stream.FlushAsync();
            }
            finally
            {
                gate.Release();
            }
        }
    }
}
