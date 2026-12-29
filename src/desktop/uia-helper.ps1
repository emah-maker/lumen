# [desktop apps] The Windows UI Automation helper (src/desktop/client.js starts it hidden and keeps it while the AI uses other apps).
# One request per line on stdin, one answer per line on stdout, both JSON: {"id":1,"cmd":"apps"} -> {"id":1,"ok":true,...}.
# Nothing from a request is ever run as code: a command name picks one of the functions below, and every value is data.
# It never touches a password field: such a node is reported as {pw:true} with nothing else, and settext / invoke refuse one.
# It starts no program except through `launch`, and then only a shortcut or App Paths entry that `resolve` itself reported.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Web.Extensions, System.Windows.Forms, System.Drawing
$A = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$ser.MaxJsonLength = [int]::MaxValue
$ser.RecursionLimit = 200
$script:els = @{}
$script:seq = 0
$script:procs = @{}
$script:native = $false
$script:launchable = @{}
# A field that says it is a password (or a PIN, secret, card code) is treated as one even when the app does not report IsPassword.
$PWRE = '(?i)pass(word|code|phrase)|\bpin\b|secret|\btoken\b|api[ _-]?key|recovery[ _-]?code|\bcvv\b|\bcvc\b|security code'
$PWTYPES = @('Edit', 'Pane', 'ComboBox', 'Document', 'Custom', 'Spinner')
# Test seam (src/desktop tests only; the client sets this variable only in a development test run, never in a packaged Lumen):
# a request may carry test = { states: [...], sink: true, delay: ms } to script what the keyboard guard sees and to collect keys instead of sending them.
$TEST = ($env:LUMEN_DESKTOP_TEST -eq '1')
$SHELL = @('Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland', 'XamlExplorerHostIslandWindow', 'Windows.UI.Core.CoreWindow', 'MSCTFIME UI', 'IME', 'tooltips_class32')

# A second runspace, opened in the background, for Invoke (which can wait on a dialog): ready by the first click.
$script:rs = [runspacefactory]::CreateRunspace()
$script:rs.ApartmentState = 'MTA'
$script:rs.OpenAsync()

function Send($o) { [Console]::Out.WriteLine($ser.Serialize($o)); [Console]::Out.Flush() }

# P/Invoke is compiled the first time a screenshot or a focus needs it (about half a second), never at start.
function Ensure-Native {
  if ($script:native) { return }
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Diagnostics; using System.Drawing; using System.Drawing.Drawing2D; using System.Drawing.Imaging; using System.IO; using System.Linq; using System.Runtime.InteropServices;
public static class LumenNative {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder sb, int max);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, System.Text.StringBuilder name, ref uint size);
  // The image path through QueryFullProcessImageName: works where Process.MainModule is refused (elevated or other-bitness programs).
  public static string ImagePath(long pid) { IntPtr h = OpenProcess(0x1000, false, (uint)pid); if (h == IntPtr.Zero) return ""; try { System.Text.StringBuilder sb = new System.Text.StringBuilder(1024); uint n = 1024; return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString() : ""; } finally { CloseHandle(h); } }
  // ---- who may send input to whom: a program's integrity level (0x2000 normal, 0x3000 run as administrator). -1 when it cannot be read.
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int length, out int needed);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  public static int Integrity(long pid) {
    IntPtr p = OpenProcess(0x1000, false, (uint)pid); if (p == IntPtr.Zero) return -1;
    IntPtr token = IntPtr.Zero; IntPtr buf = IntPtr.Zero;
    try {
      if (!OpenProcessToken(p, 0x0008, out token)) return -1;
      int need; GetTokenInformation(token, 25, IntPtr.Zero, 0, out need); if (need <= 0) return -1; // 25 = TokenIntegrityLevel
      buf = Marshal.AllocHGlobal(need);
      if (!GetTokenInformation(token, 25, buf, need, out need)) return -1;
      IntPtr sid = Marshal.ReadIntPtr(buf);
      int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
      return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
    } finally { if (buf != IntPtr.Zero) Marshal.FreeHGlobal(buf); if (token != IntPtr.Zero) CloseHandle(token); CloseHandle(p); }
  }
  // ---- the program's open menus and pop-ups: top-level windows of their own, so a picture, a read or a click of the main window alone misses them.
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  // Topmost first. A menu (#32768) of the program, or a window with no title that the approved window owns (a flyout, a drop-down list): a window
  // with a title is one of its own, listed and judged by itself. Never a click-through overlay, a shadow or a tooltip.
  static bool Tied(IntPtr o, long hwnd) { for (int i = 0; i < 16 && o != IntPtr.Zero; i++) { if (o.ToInt64() == hwnd || GetAncestor(o, 2).ToInt64() == hwnd) return true; o = GetWindow(o, 4); } return false; }
  // A layered pop-up's see-through padding and shadow come out of PrintWindow as solid black (alpha and all), so black that reaches in from
  // its edge is not part of it: true in the mask. The picture and the hit test both go by what is left.
  static bool[] SeeThrough(Bitmap b) {
    int w = b.Width, h = b.Height;
    BitmapData bd = b.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
    int stride = bd.Stride; byte[] px = new byte[stride * h]; Marshal.Copy(bd.Scan0, px, 0, px.Length); b.UnlockBits(bd);
    bool[] mask = new bool[w * h]; var todo = new System.Collections.Generic.Stack<int>();
    Action<int, int> visit = delegate(int x, int y) { if (x < 0 || y < 0 || x >= w || y >= h) return; int k = y * w + x; if (mask[k]) return; int i = y * stride + x * 3; if (px[i] != 0 || px[i + 1] != 0 || px[i + 2] != 0) return; mask[k] = true; todo.Push(k); };
    for (int x = 0; x < w; x++) { visit(x, 0); visit(x, h - 1); }
    for (int y = 0; y < h; y++) { visit(0, y); visit(w - 1, y); }
    while (todo.Count > 0) { int k = todo.Pop(); int x = k % w, y = k / w; visit(x + 1, y); visit(x - 1, y); visit(x, y + 1); visit(x, y - 1); }
    return mask;
  }
  // The picture with the masked pixels made see-through, so what is under a pop-up's padding stays visible.
  static Bitmap Cut(Bitmap b, bool[] mask) {
    Bitmap cut = b.Clone(new Rectangle(0, 0, b.Width, b.Height), PixelFormat.Format32bppArgb);
    BitmapData bd = cut.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    for (int y = 0; y < b.Height; y++) for (int x = 0; x < b.Width; x++) if (mask[y * b.Width + x]) Marshal.WriteInt32(bd.Scan0, y * bd.Stride + x * 4, 0);
    cut.UnlockBits(bd); return cut;
  }
  static bool Layered(IntPtr h) { return (GetWindowLongPtr(h, -20).ToInt64() & 0x80000) != 0 && ClassOf(h.ToInt64()) != "#32768"; }
  static Bitmap Snap(IntPtr h, int w, int ht) {
    Bitmap b = new Bitmap(w, ht, PixelFormat.Format24bppRgb);
    bool ok; using (Graphics g = Graphics.FromImage(b)) { IntPtr dc = g.GetHdc(); ok = PrintWindow(h, dc, 2); g.ReleaseHdc(dc); }
    if (ok) return b; b.Dispose(); return null;
  }
  // The visible part of a pop-up on the screen (left, top, right, bottom); null when nothing of it can be seen.
  public static int[] Bounds(long hwnd) {
    IntPtr h = new IntPtr(hwnd); RECT r; if (!GetWindowRect(h, out r) || r.R <= r.L || r.B <= r.T) return null;
    int[] all = new int[] { r.L, r.T, r.R, r.B };
    if (!Layered(h)) return all;
    int w = r.R - r.L, ht = r.B - r.T;
    using (Bitmap b = Snap(h, w, ht)) {
      if (b == null) return all;
      bool[] mask = SeeThrough(b); int l = w, t = ht, rr = -1, bb = -1;
      for (int y = 0; y < ht; y++) for (int x = 0; x < w; x++) if (!mask[y * w + x]) { if (x < l) l = x; if (x > rr) rr = x; if (y < t) t = y; if (y > bb) bb = y; }
      return rr < 0 ? null : new int[] { r.L + l, r.T + t, r.L + rr + 1, r.T + bb + 1 };
    }
  }
  // (frameHost: ApplicationFrameHost's pid for a Store app, whose one process frames every Store app; 0 otherwise)
  public static long[] Popups(long hwnd, long[] pids, long frameHost) {
    var found = new System.Collections.Generic.List<long>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (found.Count >= 8) return false;
      if (h.ToInt64() == hwnd || !IsWindowVisible(h) || IsIconic(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid); if (Array.IndexOf(pids, (long)pid) < 0) return true;
      int cloaked = 0; try { DwmGetWindowAttribute(h, 14, out cloaked, 4); } catch { }
      if (cloaked != 0 || (GetWindowLongPtr(h, -20).ToInt64() & 0x20) != 0) return true; // WS_EX_TRANSPARENT
      string cls = ClassOf(h.ToInt64());
      if (cls == "SysShadow" || cls == "IME" || cls == "MSCTFIME UI" || cls == "tooltips_class32") return true;
      if (cls != "#32768") {
        if (Title(h.ToInt64()).Length != 0) return true;
        if (!Tied(GetWindow(h, 4), hwnd)) return true; // GW_OWNER
      } else {
        // a menu belongs to the window its thread's menu loop names (or that owns it); another window's menu of the same program is not this one's
        uint mp; uint tid = GetWindowThreadProcessId(h, out mp); GTI g = new GTI(); g.cb = Marshal.SizeOf(typeof(GTI));
        IntPtr owner = GetGUIThreadInfo(tid, ref g) && g.menu != IntPtr.Zero ? g.menu : GetWindow(h, 4);
        if (owner != IntPtr.Zero) { if (!Tied(owner, hwnd)) return true; } else if (pid == frameHost) return true;
      }
      // (thin windows are borders and shadows; a layered window as large as the app is an overlay, whose picture would paint over it)
      RECT r, m; if (!GetWindowRect(h, out r) || r.R - r.L < 24 || r.B - r.T < 16) return true;
      if (cls != "#32768" && (GetWindowLongPtr(h, -20).ToInt64() & 0x80000) != 0 && GetWindowRect(new IntPtr(hwnd), out m) && r.L <= m.L && r.T <= m.T && r.R >= m.R && r.B >= m.B) return true;
      if (Bounds(h.ToInt64()) == null) return true;
      found.Add(h.ToInt64());
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  // Every visible top-level window of these processes (dialogs, menus and pop-ups included; not shadows, tooltips or input-method windows).
  public static long[] Windows(long[] pids) {
    var found = new System.Collections.Generic.List<long>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid); if (Array.IndexOf(pids, (long)pid) < 0) return true;
      if ((GetWindowLongPtr(h, -20).ToInt64() & 0x20) != 0) return true;
      string cls = ClassOf(h.ToInt64());
      if (cls == "SysShadow" || cls == "IME" || cls == "MSCTFIME UI" || cls == "tooltips_class32") return true;
      found.Add(h.ToInt64());
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  // Whether the program's window is answering Windows (WM_NULL changes nothing in it): posted input waits in line while it is not.
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  public static bool Alive(long hwnd) { return IsWindow(new IntPtr(hwnd)); }
  public static bool Responds(long hwnd, int ms) { if (!IsWindow(new IntPtr(hwnd))) return true; IntPtr r; return SendMessageTimeout(new IntPtr(hwnd), 0, IntPtr.Zero, IntPtr.Zero, 0x2, (uint)ms, out r) != IntPtr.Zero; }
  public static long ForegroundPid() { uint p; IntPtr h = GetForegroundWindow(); if (h == IntPtr.Zero) return 0; GetWindowThreadProcessId(h, out p); return p; }
  public static void Init() { try { SetProcessDPIAware(); } catch { } }
  public static long Foreground() { return GetForegroundWindow().ToInt64(); }
  [StructLayout(LayoutKind.Sequential)] struct LII { public uint cb; public uint t; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII i);
  // The tick of the last keyboard / mouse input anywhere (also the helper's own), and the tick now: how long ago the person last touched the machine.
  public static long LastInput() { LII i = new LII(); i.cb = 8; return GetLastInputInfo(ref i) ? i.t : 0; }
  public static long TickNow() { return (uint)Environment.TickCount; }
  [StructLayout(LayoutKind.Sequential)] struct GTI { public int cb, flags; public IntPtr active, focus, capture, menu, move, caret; public RECT rc; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GTI g);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  // The control that has the keyboard INSIDE a program, whichever window is in front (each program's input thread keeps its own focus). 0 when none.
  public static long FocusOf(long hwnd) { uint p; uint tid = GetWindowThreadProcessId(new IntPtr(hwnd), out p); GTI g = new GTI(); g.cb = Marshal.SizeOf(typeof(GTI)); return GetGUIThreadInfo(tid, ref g) ? g.focus.ToInt64() : 0; }
  public static bool IsPasswordEdit(long hwnd) { System.Text.StringBuilder sb = new System.Text.StringBuilder(64); GetClassName(new IntPtr(hwnd), sb, 64); return sb.ToString().IndexOf("Edit", StringComparison.OrdinalIgnoreCase) >= 0 && (GetWindowLongPtr(new IntPtr(hwnd), -16).ToInt64() & 0x20) != 0; }
  [DllImport("user32.dll")] static extern bool GetKeyboardState(byte[] s);
  [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] s);
  [DllImport("user32.dll")] static extern short VkKeyScan(char c);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  static int VkOf(string key) {
    switch (key) {
      case "enter": return 0x0D; case "tab": return 0x09; case "esc": return 0x1B; case "space": return 0x20; case "backspace": return 0x08; case "delete": return 0x2E;
      case "up": return 0x26; case "down": return 0x28; case "left": return 0x25; case "right": return 0x27; case "home": return 0x24; case "end": return 0x23;
      case "pageup": return 0x21; case "pagedown": return 0x22; case "insert": return 0x2D;
    }
    if (key.Length >= 2 && key[0] == 'f') { int n; if (int.TryParse(key.Substring(1), out n) && n >= 1 && n <= 12) return 0x6F + n; }
    if (key.Length == 1) { short v = VkKeyScan(key[0]); return v == -1 ? 0 : (v & 0xFF); }
    return 0;
  }
  // One chord posted as real key messages (down, up) to the control that has the keyboard inside the program, whichever window is in front.
  // The modifiers are set in the program's input state for the moment (this thread is joined to its input queue) so shortcuts see Ctrl / Alt / Shift held.
  // The program's own message loop turns the key into a character or a menu / accelerator command. Nothing comes forward, the person's keys are not used.
  // 0 the key-down was refused (nothing sent), 1 sent, 2 the key-down went and the key-up was refused (its window may have closed on the key-down).
  public static int PostChord(long hwnd, long focus, string key, bool ctrl, bool shift, bool alt) {
    int vk = VkOf(key); if (vk == 0) return 0;
    IntPtr h = new IntPtr(focus != 0 ? focus : hwnd); uint p; uint tid = GetWindowThreadProcessId(new IntPtr(hwnd), out p); uint me = GetCurrentThreadId();
    bool joined = tid != me && AttachThreadInput(me, tid, true);
    byte[] saved = new byte[256]; byte[] st = new byte[256];
    try {
      if (joined) { GetKeyboardState(saved); Array.Copy(saved, st, 256); if (ctrl) st[0x11] = 0x80; if (shift) st[0x10] = 0x80; if (alt) st[0x12] = 0x80; SetKeyboardState(st); }
      uint sc = MapVirtualKey((uint)vk, 0);
      bool ext = (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E;
      long down = 1 | ((long)sc << 16) | (ext ? (1L << 24) : 0) | (alt ? (1L << 29) : 0);
      long up = down | (1L << 30) | (1L << 31);
      if (!PostMessage(h, alt ? 0x104u : 0x100u, (IntPtr)vk, (IntPtr)down)) return 0;
      System.Threading.Thread.Sleep(40);
      bool ok = PostMessage(h, alt ? 0x105u : 0x101u, (IntPtr)vk, (IntPtr)up);
      System.Threading.Thread.Sleep(60);
      return ok ? 1 : 2;
    } finally { if (joined) { SetKeyboardState(saved); AttachThreadInput(me, tid, false); } }
  }
  // One chord as hardware-style input: SendInput with scan codes, the way a physical keyboard reports it. SendKeys sends virtual-key codes only, which
  // programs that read scan codes or raw input (shortcut recorders such as Logi Options+, CAD and game-style apps) ignore. False when the key has no code.
  [StructLayout(LayoutKind.Sequential)] struct KINPUT { public uint type, align; public ushort vk, sc; public uint flags, time; public IntPtr extra; public long pad; } // (40 bytes, like INPUT: the union starts at offset 8 on x64)
  [DllImport("user32.dll", EntryPoint = "SendInput")] static extern uint SendKeyInput(uint n, KINPUT[] inputs, int size);
  static KINPUT Kb(int vk, bool up) {
    KINPUT k = new KINPUT(); k.type = 1; k.vk = (ushort)vk; k.sc = (ushort)MapVirtualKey((uint)vk, 0);
    bool ext = (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E;
    k.flags = 0x0008u | (ext ? 0x0001u : 0u) | (up ? 0x0002u : 0u); // KEYEVENTF_SCANCODE (| EXTENDEDKEY) (| KEYUP)
    return k;
  }
  // 1 sent, -1 this key has no code (SendKeys is used instead), 0 Windows did not take all of it.
  public static int SendChord(string key, bool ctrl, bool shift, bool alt) {
    int vk = VkOf(key); if (vk == 0) return -1;
    var seq = new System.Collections.Generic.List<KINPUT>();
    if (ctrl) seq.Add(Kb(0x11, false)); if (shift) seq.Add(Kb(0x10, false)); if (alt) seq.Add(Kb(0x12, false));
    seq.Add(Kb(vk, false)); seq.Add(Kb(vk, true));
    if (alt) seq.Add(Kb(0x12, true)); if (shift) seq.Add(Kb(0x10, true)); if (ctrl) seq.Add(Kb(0x11, true));
    KINPUT[] a = seq.ToArray();
    int sent = (int)SendKeyInput((uint)a.Length, a, Marshal.SizeOf(typeof(KINPUT)));
    if (sent == a.Length) return 1;
    if (sent > 0) { var ups = seq.FindAll(delegate(KINPUT k) { return (k.flags & 0x0002u) != 0; }).ToArray(); SendKeyInput((uint)ups.Length, ups, Marshal.SizeOf(typeof(KINPUT))); } // (nothing stays held)
    return sent > seq.FindIndex(delegate(KINPUT k) { return k.vk == (ushort)vk; }) ? 1 : 0; // the key itself went down
  }
  // Characters posted to that control (WM_CHAR): nothing is brought forward and the person's keyboard is not used. Works for ordinary text controls.
  public static int PostText(long focus, string text) { int n = 0; foreach (char c in text) { if (!PostMessage(new IntPtr(focus), 0x0102, (IntPtr)c, IntPtr.Zero)) break; n++; } return n; } // -> how many characters were accepted
  public static bool Raise(long hwnd) { IntPtr h = new IntPtr(hwnd); if (IsIconic(h)) ShowWindow(h, 9); return SetForegroundWindow(h); }
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  // Raise, and when Windows refuses a background process the foreground: once more with this thread's input joined to the foreground window's
  // (the window that has the keyboard now lets it go). -> whether the window is in front now. (No key is sent for it.)
  public static bool RaiseHard(long hwnd) {
    IntPtr h = new IntPtr(hwnd);
    if (!IsWindow(h)) return false;
    if (IsIconic(h)) ShowWindow(h, 9);
    if (SetForegroundWindow(h) && GetForegroundWindow() == h) return true;
    IntPtr fg = GetForegroundWindow(); uint p; uint other = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out p); uint me = GetCurrentThreadId();
    bool joined = other != 0 && other != me && AttachThreadInput(me, other, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (joined) AttachThreadInput(me, other, false); }
    return GetForegroundWindow() == h;
  }
  // ---- the live picture of the card (the "frame" command): the window scaled to the card, compared with the last picture sent, a JPEG only when it changed
  public class FrameResult { public string Image, Skip; public bool Same; public int W, H; public long Ms; }
  static byte[] prevPix; static long prevHwnd; static int prevW, prevH;
  static Bitmap fullBmp; static int fullW, fullH;
  public static long OwnerPid(long hwnd) { IntPtr h = new IntPtr(hwnd); if (!IsWindow(h)) return 0; uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static string Title(long hwnd) { System.Text.StringBuilder sb = new System.Text.StringBuilder(512); GetWindowText(new IntPtr(hwnd), sb, 512); return sb.ToString(); }
  public static FrameResult Frame(long hwnd, int maxW, long quality, bool reset) {
    Stopwatch sw = Stopwatch.StartNew();
    FrameResult res = new FrameResult(); IntPtr h = new IntPtr(hwnd); RECT r;
    if (IsIconic(h)) { res.Skip = "minimized"; return res; }
    int cloaked = 0; try { DwmGetWindowAttribute(h, 14, out cloaked, 4); } catch { }
    if (!IsWindowVisible(h) || cloaked != 0) { res.Skip = "hidden"; return res; }
    if (!GetWindowRect(h, out r)) { res.Skip = "hidden"; return res; }
    int w = r.R - r.L, ht = r.B - r.T;
    if (w <= 0 || ht <= 0) { res.Skip = "hidden"; return res; }
    if (fullBmp == null || fullW != w || fullH != ht) { if (fullBmp != null) fullBmp.Dispose(); fullBmp = new Bitmap(w, ht, PixelFormat.Format24bppRgb); fullW = w; fullH = ht; }
    using (Graphics g = Graphics.FromImage(fullBmp)) { IntPtr dc = g.GetHdc(); bool ok = PrintWindow(h, dc, 2); g.ReleaseHdc(dc); if (!ok) { res.Skip = "hidden"; return res; } } // 2 = PW_RENDERFULLCONTENT
    int nw = Math.Min(w, Math.Max(80, maxW)); int nh = Math.Max(1, (int)Math.Round((double)ht * nw / w));
    using (Bitmap small = new Bitmap(nw, nh, PixelFormat.Format24bppRgb)) {
      using (Graphics g2 = Graphics.FromImage(small)) { g2.InterpolationMode = InterpolationMode.Bilinear; g2.DrawImage(fullBmp, 0, 0, nw, nh); }
      BitmapData bd = small.LockBits(new Rectangle(0, 0, nw, nh), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      int stride = bd.Stride; byte[] cur = new byte[stride * nh];
      System.Runtime.InteropServices.Marshal.Copy(bd.Scan0, cur, 0, cur.Length); small.UnlockBits(bd);
      if (!reset && prevPix != null && prevHwnd == hwnd && prevW == nw && prevH == nh && prevPix.Length == cur.Length) {
        // changed = at least 3 pixels that moved by more than 20 in some colour: a blinking caret or a clock second is not a change
        int count = 0;
        for (int y = 0; y < nh && count < 3; y++) { int row = y * stride; for (int x = 0; x < nw; x++) { int i = row + x * 3; if (Math.Abs(cur[i] - prevPix[i]) > 20 || Math.Abs(cur[i + 1] - prevPix[i + 1]) > 20 || Math.Abs(cur[i + 2] - prevPix[i + 2]) > 20) { if (++count >= 3) break; } } }
        if (count < 3) { res.Same = true; res.Ms = sw.ElapsedMilliseconds; return res; }
      }
      prevPix = cur; prevHwnd = hwnd; prevW = nw; prevH = nh;
      ImageCodecInfo jpg = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
      EncoderParameters ep = new EncoderParameters(1); ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
      using (MemoryStream ms = new MemoryStream()) { small.Save(ms, jpg, ep); res.Image = Convert.ToBase64String(ms.ToArray()); }
      res.W = nw; res.H = nh; res.Ms = sw.ElapsedMilliseconds; return res;
    }
  }
  // A picture of the window: the JPEG, its size, and the window's size when it was taken (click_at maps the picture's pixels back onto the window with them).
  // OX, OY, UW, UH: the part of the screen the picture shows, from the window's top left corner (the window itself, grown to hold its open menus
  // and pop-ups); Pops: where each of those was, as left, top, right, bottom in the same coordinates.
  public class Shot { public string Image; public int W, H, RW, RH, OX, OY, UW, UH; public int[] Pops; public long[] PopIds; }
  public static Shot Capture(long hwnd, int maxW, long quality, long[] popups) {
    IntPtr h = new IntPtr(hwnd); RECT r;
    if (!GetWindowRect(h, out r)) return null;
    int w = r.R - r.L, ht = r.B - r.T;
    if (w <= 0 || ht <= 0 || IsIconic(h)) return null;
    int ul = r.L, ut = r.T, ur = r.R, ub = r.B;
    var pops = new System.Collections.Generic.List<int>(); var ids = new System.Collections.Generic.List<long>();
    foreach (long p in popups) {
      int[] q = Bounds(p); if (q == null) continue;
      ul = Math.Min(ul, q[0]); ut = Math.Min(ut, q[1]); ur = Math.Max(ur, q[2]); ub = Math.Max(ub, q[3]);
      ids.Add(p); pops.Add(q[0] - r.L); pops.Add(q[1] - r.T); pops.Add(q[2] - r.L); pops.Add(q[3] - r.T);
    }
    int uw = ur - ul, uh = ub - ut;
    using (Bitmap full = new Bitmap(uw, uh, PixelFormat.Format24bppRgb)) {
      using (Graphics g = Graphics.FromImage(full)) {
        g.Clear(Color.Gray);
        using (Bitmap main = new Bitmap(w, ht, PixelFormat.Format24bppRgb)) {
          using (Graphics gm = Graphics.FromImage(main)) { IntPtr dc = gm.GetHdc(); bool ok = PrintWindow(h, dc, 2); gm.ReleaseHdc(dc); if (!ok) return null; }
          g.DrawImageUnscaled(main, r.L - ul, r.T - ut);
        }
        for (int i = popups.Length - 1; i >= 0; i--) { // (topmost last)
          RECT q; IntPtr ph = new IntPtr(popups[i]); if (!GetWindowRect(ph, out q) || q.R <= q.L || q.B <= q.T) continue;
          using (Bitmap pop = Snap(ph, q.R - q.L, q.B - q.T)) {
            if (pop == null) continue;
            if (!Layered(ph)) { g.DrawImageUnscaled(pop, q.L - ul, q.T - ut); continue; }
            using (Bitmap cut = Cut(pop, SeeThrough(pop))) g.DrawImageUnscaled(cut, q.L - ul, q.T - ut);
          }
        }
      }
      int nw = Math.Min(uw, Math.Max(80, maxW)); int nh = Math.Max(1, (int)Math.Round((double)uh * nw / uw));
      using (Bitmap small = new Bitmap(nw, nh, PixelFormat.Format24bppRgb)) {
        using (Graphics g2 = Graphics.FromImage(small)) { g2.InterpolationMode = InterpolationMode.Bilinear; g2.DrawImage(full, 0, 0, nw, nh); }
        ImageCodecInfo jpg = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
        EncoderParameters ep = new EncoderParameters(1); ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        using (MemoryStream ms = new MemoryStream()) { small.Save(ms, jpg, ep); return new Shot { Image = Convert.ToBase64String(ms.ToArray()), W = nw, H = nh, RW = w, RH = ht, OX = ul - r.L, OY = ut - r.T, UW = uw, UH = uh, Pops = pops.ToArray(), PopIds = ids.ToArray() }; }
      }
    }
  }
  // ---- the mouse (the "mouse" command): where a window is, which program owns the window at a screen point, and SendInput
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public MOUSEINPUT mi; } // (MOUSEINPUT is the union's largest member, so the size is right on x86 and x64)
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public static int[] Rect(long hwnd) { IntPtr h = new IntPtr(hwnd); RECT r; if (!IsWindow(h) || IsIconic(h) || !GetWindowRect(h, out r)) return null; return new int[] { r.L, r.T, r.R, r.B }; }
  // The program whose top-level window is at this screen point (GA_ROOT), so a click is only sent where the approved program would get it.
  public static long PidAt(int x, int y) { POINT p; p.X = x; p.Y = y; IntPtr w = WindowFromPoint(p); if (w == IntPtr.Zero) return 0; IntPtr root = GetAncestor(w, 2); uint pid; GetWindowThreadProcessId(root == IntPtr.Zero ? w : root, out pid); return pid; }
  static bool Send(uint flags, int dx, int dy, uint data) { INPUT[] i = new INPUT[1]; i[0].type = 0; i[0].mi.dx = dx; i[0].mi.dy = dy; i[0].mi.flags = flags; i[0].mi.data = data; return SendInput(1, i, Marshal.SizeOf(typeof(INPUT))) == 1; }
  public static bool Move(int x, int y) { // absolute, over the whole virtual desktop (every monitor)
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = Math.Max(2, GetSystemMetrics(78)), vh = Math.Max(2, GetSystemMetrics(79));
    return Send(0x0001 | 0x8000 | 0x4000, (int)Math.Round((x - vx) * 65535.0 / (vw - 1)), (int)Math.Round((y - vy) * 65535.0 / (vh - 1)), 0);
  }
  public static bool Button(string b, bool down) { uint f = b == "right" ? (down ? 0x0008u : 0x0010u) : b == "middle" ? (down ? 0x0020u : 0x0040u) : (down ? 0x0002u : 0x0004u); return Send(f, 0, 0, 0); }
  public static bool Wheel(int delta, bool horizontal) { return Send(horizontal ? 0x01000u : 0x0800u, 0, 0, unchecked((uint)delta)); }
  // ---- without the system pointer: window messages posted to the window at a point (the person's mouse never moves)
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr h, POINT p, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder sb, int max);
  // The deepest visible child of the approved window at a screen point (CWP_SKIPINVISIBLE | CWP_SKIPTRANSPARENT): the window a click there
  // reaches, found from the app's own window down, so another window covering the spot is never the one written to.
  public static long DeepChild(long hwnd, int x, int y) {
    IntPtr h = new IntPtr(hwnd);
    for (int i = 0; i < 32; i++) { POINT p; p.X = x; p.Y = y; ScreenToClient(h, ref p); IntPtr c = ChildWindowFromPointEx(h, p, 0x0001 | 0x0004); if (c == IntPtr.Zero || c == h) break; h = c; }
    return h.ToInt64();
  }
  public static string ClassOf(long hwnd) { System.Text.StringBuilder sb = new System.Text.StringBuilder(256); GetClassName(new IntPtr(hwnd), sb, 256); return sb.ToString(); }
  static IntPtr Pack(int x, int y) { return new IntPtr(unchecked((int)(((uint)(y & 0xffff) << 16) | (uint)(x & 0xffff)))); }
  // Button and move messages carry the point in the window's client coordinates; the wheel carries it in screen coordinates.
  // Each answers 0, or the Windows error when the message was not accepted (5 = access denied).
  public static int PostClient(long hwnd, uint msg, uint wp, int sx, int sy) { IntPtr h = new IntPtr(hwnd); POINT p; p.X = sx; p.Y = sy; ScreenToClient(h, ref p); return PostMessage(h, msg, new IntPtr((long)wp), Pack(p.X, p.Y)) ? 0 : Math.Max(1, Marshal.GetLastWin32Error()); }
  public static int PostScreen(long hwnd, uint msg, uint wp, int sx, int sy) { return PostMessage(new IntPtr(hwnd), msg, new IntPtr((long)wp), Pack(sx, sy)) ? 0 : Math.Max(1, Marshal.GetLastWin32Error()); }
}
'@
  [LumenNative]::Init()
  $script:native = $true
}

# Who a process really is: its image path, the name inside the file, its start time. Cached by pid AND start time, so a reused pid is never taken for the old program.
function Proc-Info($procId) {
  $info = @{ proc = ''; exe = ''; description = ''; original = ''; company = ''; start = 0; rights = 'unknown' }
  try {
    $p = [System.Diagnostics.Process]::GetProcessById([int]$procId)
    $info.start = [int64]([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() # (milliseconds: small enough to cross JSON as an exact number)
    $key = "$procId-$($info.start)"
    if ($script:procs.ContainsKey($key)) { return $script:procs[$key] }
    $info.proc = $p.ProcessName
    try { $info.exe = $p.MainModule.FileName } catch { }
    if (-not $info.exe) { try { Ensure-Native; $info.exe = [LumenNative]::ImagePath([int64]$procId) } catch { } }
    if ($info.exe) { try { $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($info.exe); $info.description = [string]$vi.FileDescription; $info.original = [string]$vi.OriginalFilename; $info.company = [string]$vi.CompanyName } catch { } }
    $info.rights = Rights-Of $procId
    $script:procs[$key] = $info
  } catch { }
  return $info
}

# Whether a program runs with higher rights than Lumen (and so than this helper), which makes Windows block Lumen's input to it: 'admin'
# (higher, at the administrator level 0x3000 or above), 'higher' (higher but not that), 'same' (not higher), or 'unknown' when its rights
# cannot be read. Unknown is never reported as administrator.
function Rights-From([int]$mine, [int]$theirs) {
  if ($theirs -lt 0 -or $mine -lt 0) { return 'unknown' }
  if ($theirs -le $mine) { return 'same' }
  if ($theirs -ge 0x3000) { return 'admin' }
  return 'higher'
}
$script:ownLevel = -2
function Rights-Of($procId) {
  try {
    Ensure-Native
    if ($script:ownLevel -eq -2) { $script:ownLevel = [LumenNative]::Integrity([int64]$PID) }
    return (Rights-From $script:ownLevel ([LumenNative]::Integrity([int64]$procId)))
  } catch { return 'unknown' }
}

# A top-level window's program. A packaged (UWP) app's window belongs to ApplicationFrameHost; the program is the one that owns the
# Windows.UI.Core.CoreWindow inside it. If that cannot be found the window stays "ApplicationFrameHost", which the policy refuses.
function Resolve-Window($w) {
  $c = $w.Current
  $out = @{ pid = [int]$c.ProcessId; hpid = 0; frame = $false }
  $ident = [int]$c.ProcessId
  if ($c.ClassName -eq 'ApplicationFrameWindow') {
    $out.frame = $true
    try {
      $core = $w.FindFirst($TS::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, 'Windows.UI.Core.CoreWindow')))
      if ($core -ne $null -and [int]$core.Current.ProcessId -ne $ident) { $out.hpid = [int]$core.Current.ProcessId; $ident = $out.hpid }
    } catch { }
  }
  $out.info = Proc-Info $ident
  return $out
}

function Win-Element($hwnd) { return $A::FromHandle([IntPtr][int64]$hwnd) }

function Cmd-Apps($req) {
  $kids = $A::RootElement.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
  $list = New-Object System.Collections.ArrayList
  $errors = New-Object System.Collections.ArrayList # why a window was left out (read by the tests; the AI never sees it)
  foreach ($w in $kids) {
    $h = 0
    try {
      $c = $w.Current
      $h = [int64]$c.NativeWindowHandle
      if ($h -eq 0) { continue }
      if ($SHELL -contains $c.ClassName) { continue }
      if (-not $c.Name) { if ($TEST) { [void]$errors.Add(@{ hwnd = $h; pid = [int]$c.ProcessId; why = 'no name' }) }; continue }
      $rw = Resolve-Window $w
      $pi = $rw.info
      $min = $false
      try { $wp = $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern); $min = ($wp.Current.WindowVisualState -eq 'Minimized') } catch { }
      [void]$list.Add(@{ hwnd = $h; pid = $rw.pid; hpid = $rw.hpid; frame = $rw.frame; start = $pi.start; proc = $pi.proc; exe = $pi.exe; original = $pi.original; company = $pi.company; description = $pi.description; rights = $pi.rights; title = $c.Name; minimized = $min })
      # Dialogs the program owns (Save As, Find and Replace, a check-out prompt) are not root windows in UI Automation: they sit under their owner.
      try {
        if (-not $min) {
          $dlgs = $w.FindAll($TS::Children, (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)))
          foreach ($d in $dlgs) {
            $dc = $d.Current
            $dh = [int64]$dc.NativeWindowHandle
            if ($dh -eq 0 -or -not $dc.Name -or $dc.IsOffscreen) { continue }
            [void]$list.Add(@{ hwnd = $dh; pid = $rw.pid; hpid = $rw.hpid; frame = $rw.frame; start = $pi.start; proc = $pi.proc; exe = $pi.exe; original = $pi.original; company = $pi.company; description = $pi.description; rights = $pi.rights; title = $dc.Name; minimized = $false })
          }
        }
      } catch { [void]$errors.Add(@{ hwnd = $h; why = "dialogs: $($_.Exception.Message)" }) }
    } catch { [void]$errors.Add(@{ hwnd = $h; why = [string]$_.Exception.Message }) }
  }
  return @{ apps = $list.ToArray(); errors = $errors.ToArray() }
}

# Every call that acts on, reads or captures a window names the program it was approved for (pid, hosted pid, start time); if the window now
# belongs to anything else (the handle was reused, the pid was), nothing is done. Returns the window element and the pids that may hold the keyboard.
function Get-Target($req) {
  $e = Win-Element $req['hwnd']
  if ($req['pid'] -ne $null -and [int]$req['pid'] -ne [int]$e.Current.ProcessId) { throw 'That window now belongs to a different program. Call list_apps again.' }
  if ($req['start']) {
    $rw = Resolve-Window $e
    if ([int]$rw.hpid -ne [int]$req['hpid'] -or [int64]$rw.info.start -ne [int64]$req['start']) { throw 'That window now belongs to a different program. Call list_apps again.' }
  }
  $pids = @([int]$e.Current.ProcessId)
  if ($req['hpid']) { $pids += [int]$req['hpid'] }
  return @{ el = $e; pids = $pids }
}

function Cmd-Focus($req) {
  $t = Get-Target $req
  $e = $t.el
  try { $wp = $e.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern); if ($wp.Current.WindowVisualState -eq 'Minimized') { $wp.SetWindowVisualState('Normal') } } catch { }
  # Someone typing or moving the mouse keeps the front: reading and clicking by item still work without it.
  if ($req['raise']) { Ensure-Native; if (-not (User-Busy)) { try { $e.SetFocus() } catch { }; [void][LumenNative]::Raise([int64]$req['hwnd']) } }
  else { try { $e.SetFocus() } catch { } }
  Start-Sleep -Milliseconds 80
  $fg = 0; if ($script:native) { $fg = [LumenNative]::Foreground() }
  return @{ foreground = ($fg -eq [int64]$req['hwnd']) }
}

# ---- between the steps of a step list: the pinned window is still the approved program's, its title and size now, the program's windows, and
# whether it answers. userTyping: the person used the keyboard or mouse in this program's window just now.
function Cmd-Probe($req) {
  Ensure-Native
  $hwnd = [int64]$req['hwnd']
  $pids = @([long]$req['pid']); if ($req['hpid']) { $pids += [long]$req['hpid'] }
  $windows = [LumenNative]::Windows([long[]]$pids)
  if ($windows -notcontains $hwnd) { return @{ gone = $true; windows = $windows } }
  $null = Get-Target $req
  $rect = [LumenNative]::Rect($hwnd)
  $size = ''; if ($rect -ne $null) { $size = "$($rect[2] - $rect[0])x$($rect[3] - $rect[1])" }
  return @{ title = [LumenNative]::Title($hwnd); size = $size; windows = $windows; responds = [LumenNative]::Responds($hwnd, 500); userTyping = [bool]((User-Busy) -and ($pids -contains [long][LumenNative]::ForegroundPid())) }
}

# ---- the tree
$script:nodeBudget = 0
$script:deadline = [DateTime]::MinValue
$script:truncated = $false
$script:rootOff = $false

# A field is a password when the app says so (IsPassword) or when it calls itself one: its own name or automation id, or its label.
function Test-PwText([string]$ct, [string]$name, [string]$aid, [string]$label) {
  if ($PWTYPES -notcontains $ct) { return $false }
  return (($name -match $PWRE) -or ($aid -match $PWRE) -or ($label -match $PWRE))
}
function Label-Of($el) {
  try { $lb = $el.Current.LabeledBy; if ($lb -ne $null) { return [string]$lb.Current.Name } } catch { }
  return ''
}
function Test-PwElement($el) {
  try {
    $ec = $el.Current
    if ($ec.IsPassword) { return $true }
    $ct = ($ec.ControlType.ProgrammaticName -replace '^ControlType\.', '')
    if ($PWTYPES -notcontains $ct) { return $false }
    return (Test-PwText $ct ([string]$ec.Name) ([string]$ec.AutomationId) (Label-Of $el))
  } catch { return $true }
}

function Pat($el, $pattern) {
  try { return $el.GetCurrentPattern($pattern) } catch { return $null }
}

$script:skip = @()
function Walk-Node($el, $depth, $walker) {
  if ($script:nodeBudget -le 0 -or [DateTime]::UtcNow -gt $script:deadline) { $script:truncated = $true; return $null }
  $c = $el.Cached
  if ($c.IsPassword -or @('Edit', 'Document', 'ComboBox', 'Spinner') -contains ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '')) { $script:holdsText = $true }
  if ($c.IsPassword) { return @{ pw = $true } }   # nothing else about a password field is read
  $script:nodeBudget--
  $ct = ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '')
  if ($PWTYPES -contains $ct) { if (Test-PwText $ct ([string]$c.Name) ([string]$c.AutomationId) (Label-Of $el)) { return @{ pw = $true } } } # reads follow the same rule as acts
  $node = @{ t = $ct }
  $name = $c.Name
  if ($name) { $node['n'] = $name.Substring(0, [Math]::Min($name.Length, 200)) }
  if ($c.AutomationId) { $node['a'] = $c.AutomationId }
  if (-not $c.IsEnabled) { $node['en'] = $false }
  if ($depth -eq 0) { $script:rootOff = [bool]$c.IsOffscreen }
  if ($c.IsOffscreen -and -not $script:rootOff) { $node['off'] = $true }
  if (-not $c.IsOffscreen -or $script:rootOff -or $depth -eq 0) {
    $letters = ''
    if ($el.GetCachedPropertyValue($A::IsInvokePatternAvailableProperty)) { $letters += 'i' }
    $hasValue = [bool]$el.GetCachedPropertyValue($A::IsValuePatternAvailableProperty)
    if ($hasValue) { $letters += 'v' }
    $hasToggle = [bool]$el.GetCachedPropertyValue($A::IsTogglePatternAvailableProperty)
    if ($hasToggle) { $letters += 't' }
    $hasSel = [bool]$el.GetCachedPropertyValue($A::IsSelectionItemPatternAvailableProperty)
    if ($hasSel) { $letters += 's' }
    $hasExp = [bool]$el.GetCachedPropertyValue($A::IsExpandCollapsePatternAvailableProperty)
    if ($hasExp) { $letters += 'e' }
    if ($hasValue -and ($ct -eq 'Edit' -or $ct -eq 'ComboBox' -or $ct -eq 'Document' -or $ct -eq 'Spinner' -or $ct -eq 'Slider')) {
      $vp = Pat $el ([System.Windows.Automation.ValuePattern]::Pattern)
      if ($vp) { $v = $vp.Current.Value; if ($v) { $node['v'] = $v.Substring(0, [Math]::Min($v.Length, 400)) }; if ($vp.Current.IsReadOnly) { $node['ro'] = $true } }
    } elseif ($ct -eq 'Document' -or $ct -eq 'Edit') {
      $tp = Pat $el ([System.Windows.Automation.TextPattern]::Pattern)
      if ($tp) { try { $v = $tp.DocumentRange.GetText(1500); if ($v) { $node['v'] = $v } } catch { } }
    }
    if ($hasToggle) { $tg = Pat $el ([System.Windows.Automation.TogglePattern]::Pattern); if ($tg -and $tg.Current.ToggleState -eq 'On') { $node['k'] = $true } }
    if ($hasSel) { $sp = Pat $el ([System.Windows.Automation.SelectionItemPattern]::Pattern); if ($sp -and $sp.Current.IsSelected) { $node['s'] = $true; if ($ct -eq 'RadioButton') { $node['k'] = $true } } }
    if ($hasExp) { $ep = Pat $el ([System.Windows.Automation.ExpandCollapsePattern]::Pattern); if ($ep -and $ep.Current.ExpandCollapseState -eq 'Expanded') { $node['x'] = $true } }
    if ($letters -or $name -or $node.ContainsKey('v')) {
      $script:seq++
      $id = 'e' + $script:seq
      $script:els[$id] = $el
      $node['i'] = $id
      $node['p'] = $letters
    }
  }
  if ($depth -lt 22) {
    $kids = New-Object System.Collections.ArrayList
    try {
      $k = $walker.GetFirstChild($el, $script:cr)
      while ($k -ne $null) {
        $child = $null
        if (-not $script:skip.Count -or $script:skip -notcontains [int64]$k.Cached.NativeWindowHandle) { $child = Walk-Node $k ($depth + 1) $walker } # (a pop-up is read once, at the top)
        if ($child -ne $null) { [void]$kids.Add($child) }
        if ($script:nodeBudget -le 0) { break }
        $k = $walker.GetNextSibling($k, $script:cr)
      }
    } catch { }
    if ($kids.Count) { $node['c'] = $kids.ToArray() }
  }
  return $node
}

function Get-Popups($req, $t) {
  $frameHost = 0; if ($req['hpid']) { $frameHost = [int64]$t.pids[0] }
  return [LumenNative]::Popups([int64]$req['hwnd'], [long[]]$t.pids, [int64]$frameHost)
}

function Cmd-Tree($req) {
  $t = Get-Target $req
  Ensure-Native
  $popups = @(Get-Popups $req $t)
  $script:els = @{}
  $script:seq = 0
  $script:nodeBudget = [int]$req['max']; if ($script:nodeBudget -le 0) { $script:nodeBudget = 700 }
  $script:deadline = [DateTime]::UtcNow.AddMilliseconds(4500)
  $script:truncated = $false
  $script:cr = New-Object System.Windows.Automation.CacheRequest
  $cr = $script:cr
  foreach ($p in @($A::NameProperty, $A::ControlTypeProperty, $A::IsPasswordProperty, $A::IsEnabledProperty, $A::IsOffscreenProperty, $A::AutomationIdProperty, $A::IsInvokePatternAvailableProperty, $A::IsValuePatternAvailableProperty, $A::IsTogglePatternAvailableProperty, $A::IsSelectionItemPatternAvailableProperty, $A::IsExpandCollapsePatternAvailableProperty, $A::NativeWindowHandleProperty)) { $cr.Add($p) }
  $script:holdsText = $false
  $cr.TreeScope = $TS::Element
  $scope = $cr.Activate()
  try {
    $root = Win-Element $req['hwnd']
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $script:skip = $popups
    $tree = Walk-Node $root 0 $walker
    $script:skip = @()
    if ($req['popups'] -and $popups.Count -and $tree -ne $null -and -not $tree.pw) {
      $script:nodeBudget = [Math]::Max($script:nodeBudget, 150); $script:deadline = [DateTime]::UtcNow.AddMilliseconds(1500)
      $open = New-Object System.Collections.ArrayList
      foreach ($p in $popups) { try { $n = Walk-Node (Win-Element $p) 1 $walker; if ($n -ne $null) { [void]$open.Add($n) } } catch { } }
      if ($open.Count) { $kids = @($open.ToArray()); if ($tree['c']) { $kids += @($tree['c']) }; $tree['c'] = $kids }
    }
  } finally { $scope.Dispose() }
  # (WinForms text boxes are not seen as fields by this client, so any WinForms window counts as holding one)
  try { if ($A::FromHandle([IntPtr][int64]$req['hwnd']).Current.FrameworkId -eq 'WinForm') { $script:holdsText = $true } } catch { $script:holdsText = $true }
  return @{ tree = $tree; truncated = $script:truncated; holdsText = $script:holdsText }
}

# ---- acting
# $want (a step list): what the item was when it was read; a list that reused it for another row must not be acted on.
function Get-El($id, $want) {
  $e = $script:els[[string]$id]
  if ($e -eq $null) { throw "No item $id. Read the app again (read_app) and use an id from that." }
  try { if (Test-PwElement $e) { throw 'That is a password field. The AI never uses these.' } } catch [System.Windows.Automation.ElementNotAvailableException] { throw "Item $id is gone. Read the app again." }
  if ($want) {
    $name = [string]$e.Current.Name; if ($name.Length -gt 200) { $name = $name.Substring(0, 200) }
    if (($e.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '') -cne [string]$want['t'] -or $name -cne [string]$want['n']) { throw "Item $id is not what it was when the app was read, so nothing was done to it. Read the app again." }
  }
  return $e
}

# What the keyboard guard sees right before keys are sent: which program has the foreground, which element has the focus, whether it is a password.
function Get-InputState($req) {
  if ($TEST -and $req['test'] -and $req['test']['states']) {
    $q = $script:testStates
    if ($q -eq $null -or $script:testStatesFor -ne $req['id']) { $script:testStates = [System.Collections.ArrayList]@($req['test']['states']); $script:testStatesFor = $req['id']; $q = $script:testStates }
    $st = $q[0]; if ($q.Count -gt 1) { $q.RemoveAt(0) }
    $fpid = 0; try { $fpid = [int](Win-Element $st['hwnd']).Current.ProcessId } catch { }
    return @{ fgPid = $fpid; focusPid = $fpid; password = [bool]$st['password'] }
  }
  Ensure-Native
  $f = $A::FocusedElement
  $fp = 0; $pw = $false
  if ($f -ne $null) { $fp = [int]$f.Current.ProcessId; $pw = (Test-PwElement $f) }
  return @{ fgPid = [int][LumenNative]::ForegroundPid(); focusPid = $fp; password = $pw }
}

function Escape-Keys([string]$s) { $s = $s -replace "`r`n|`r", "`n"; return [regex]::Replace($s, '[+^%~(){}\[\]\n]', { param($m) if ($m.Value -eq "`n") { '{ENTER}' } else { '{' + $m.Value + '}' } }) }

# Text in pieces of at most 16 characters (never splitting a surrogate pair), each already escaped for SendKeys.
function Split-Text([string]$text) {
  $out = New-Object System.Collections.ArrayList
  $i = 0
  while ($i -lt $text.Length) {
    $n = [Math]::Min(16, $text.Length - $i)
    if ($n -lt $text.Length - $i -and [char]::IsHighSurrogate($text[$i + $n - 1])) { $n-- }
    $piece = $text.Substring($i, $n)
    [void]$out.Add(@{ keys = (Escape-Keys $piece); n = $n })
    $i += $n
  }
  return $out
}

# Keys go to the window in front, and Windows ignores a background helper's SetFocus while another window has the foreground: typing into Word
# while Lumen (or anything else) was in front stopped at the first key, "the keyboard focus left the app". With raise (Lumen asks for it, having
# let the helper take the foreground: AllowSetForegroundWindow), the app's window is brought forward once, before the first key and before the
# field gets the focus. The guard below is unchanged: if the user takes the foreground while it types, it still stops.
function Bring-Forward($req) {
  if (-not $req['raise'] -or -not $req['hwnd']) { return }
  if ($TEST -and $req['test'] -and $req['test']['states']) { return }   # (a test's scripted foreground)
  Ensure-Native
  Wait-User
  $h = [int64]$req['hwnd']
  $fg = [LumenNative]::Foreground()
  if ($fg -eq $h) { return }
  if (-not $script:prevFg) { $script:prevFg = $fg }   # (Handle puts the person's window back in front when the call is done)
  [void][LumenNative]::RaiseHard($h)
  Start-Sleep -Milliseconds 120
}

# The AI never takes the keyboard, the pointer or the front from someone who is using them. The last input the helper itself sent is not the
# person's (it moves the last-input time too): only input after that counts. Busy = input in the last 1.5 s; Wait-User waits up to 8 s for a pause.
$script:ownInput = 0
$script:prevFg = 0
function Note-Own { if ($script:native) { $script:ownInput = [LumenNative]::LastInput() } }
function User-Busy {
  if ($TEST) { return $false }
  Ensure-Native
  $t = [LumenNative]::LastInput()
  if ($t -eq 0 -or $t -eq $script:ownInput) { return $false }
  return ([Math]::Abs([LumenNative]::TickNow() - $t) -lt 1500)
}
function Wait-User {
  $end = [DateTime]::UtcNow.AddSeconds(8)
  while (User-Busy) {
    if ([DateTime]::UtcNow -gt $end) { throw 'You are using the keyboard or the mouse right now, so nothing was sent to the app. Nothing was changed. Try again in a moment.' }
    Start-Sleep -Milliseconds 250
  }
}
# Posted text and keys go to whatever holds the keyboard inside a program that is in the background, where Windows' focused element is someone
# else's. Outside Win32 a password box is not a window of its own (WPF, browsers, Electron), so they are posted only to what is verified not to
# be one: a Win32 edit box, or a focused element that says it is an Edit and not a password. Anything else takes the guarded way.
function Test-PostSafe([int64]$focus) {
  try {
    $e = Win-Element $focus
    if ([LumenNative]::ClassOf($focus) -match '^(Edit|RichEdit\w*|WindowsForms10\.(EDIT|RichEdit\w*)\..*)$') { return (-not (Test-PwElement $e)) }
    $f = $e.FindFirst($TS::Subtree, (New-Object System.Windows.Automation.PropertyCondition($A::HasKeyboardFocusProperty, $true)))
    if ($f -eq $null -or $f.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit) { return $false }
    return (-not (Test-PwElement $f))
  } catch { return $false }
}
# A test that scripts what the keyboard guard sees collects its keys instead of sending them: nothing is given the real focus either.
function Test-Scripted($req) { return [bool]($TEST -and $req['test'] -and $req['test']['states']) }

# While the person is typing, text goes to the app's own focused control without touching the front or their keyboard. $true when posted,
# $false when this way does not fit (nobody is typing, no control with the focus, not the approved program's, not verified as a safe target) and the usual way should run.
function Try-PostText($req, $pids, [string]$text) {
  if (-not (User-Busy) -and -not (Test-Background $req $pids)) { return $false }
  $f = [LumenNative]::FocusOf([int64]$req['hwnd'])
  if (-not $f) { return $false }
  if ($pids -notcontains [int][LumenNative]::OwnerPid($f)) { return $false }
  if ([LumenNative]::IsPasswordEdit($f)) { throw 'Stopped: the keyboard focus is in a password field, which the AI never types into.' }
  if (-not (Test-PostSafe $f)) { return $false }
  $n = [LumenNative]::PostText($f, $text)
  if ($n -lt $text.Length -and ($n -eq 0 -or [LumenNative]::Alive($f))) { throw "Windows did not accept the text as window messages: $n of $($text.Length) characters were sent. Read the app again before trying once more." }
  return $true
}
# Says so when the program is not answering: posted input waits in line, so nothing may have happened yet.
function Busy-Note($req, $answer) {
  if (-not [LumenNative]::Alive([int64]$req['hwnd'])) { $answer['closed'] = $true; return $answer } # (a dialog that closed on the input is not busy)
  if ($TEST -and $req['test'] -and $req['test']['busy']) { $answer['busy'] = $true }
  elseif (-not ($TEST -and $req['test'] -and $req['test']['sink']) -and -not [LumenNative]::Responds([int64]$req['hwnd'], 2000)) { $answer['busy'] = $true }
  return $answer
}
# After a call that had to bring the app forward: the window the person was in goes back in front (unless they moved on, or it is the app's own).
function Restore-Fg($req) {
  $p = $script:prevFg; $script:prevFg = 0
  if (-not $p -or $TEST -or -not $req['hwnd']) { return }
  try {
    Ensure-Native
    Start-Sleep -Milliseconds 60
    if ([LumenNative]::Foreground() -ne [int64]$req['hwnd']) { return }
    if ([LumenNative]::OwnerPid($p) -eq [LumenNative]::OwnerPid([int64]$req['hwnd'])) { return }
    [void][LumenNative]::RaiseHard($p)
  } catch { }
}

# Sends the pieces one at a time. Before EACH piece: the foreground window must belong to the approved program, the keyboard focus must be in it,
# and the focused element must not be a password field. The first piece that fails stops everything; what was typed so far is reported.
function Send-Guarded($pieces, $pids, $req) {
  $sent = 0; $total = 0; foreach ($p in $pieces) { $total += $p.n }
  $why = ''
  $sink = New-Object System.Collections.ArrayList
  foreach ($p in $pieces) {
    $st = Get-InputState $req
    if ($pids -notcontains [int]$st.fgPid) { $why = 'focus'; break }
    if ($pids -notcontains [int]$st.focusPid) { $why = 'focus'; break }
    if ($st.password) { $why = 'password'; break }
    if ($TEST -and $req['test'] -and $req['test']['sink']) {
      if ($req['test']['refuse']) { $why = 'refused'; break }
      [void]$sink.Add($p.keys)
    } else {
      $rc = -1
      if ($p.spec) { $rc = [LumenNative]::SendChord([string]$p.spec['key'], (@($p.spec['mods']) -contains 'ctrl'), (@($p.spec['mods']) -contains 'shift'), (@($p.spec['mods']) -contains 'alt')) }
      if ($rc -eq 0) { $why = 'refused'; break }
      if ($rc -lt 0) { [System.Windows.Forms.SendKeys]::SendWait($p.keys) }
    }
    $sent += $p.n
    Note-Own
    if ($TEST -and $req['test'] -and $req['test']['delay']) { Start-Sleep -Milliseconds ([int]$req['test']['delay']) }
  }
  return @{ sent = $sent; total = $total; stopped = $why; sink = $sink.ToArray() }
}
function Refuse-Partial($r) {
  $tail = ''
  if ($TEST) { $tail = ' [sink: ' + ($r.sink -join '') + ']' } # (test runs only: what would have been typed, so a test can see the rest was not)
  if ($r.stopped -eq 'password') { throw "Stopped: the keyboard focus moved to a password field, which the AI never types into. $($r.sent) of $($r.total) characters were typed before that. The rest was NOT typed.$tail" }
  if ($r.stopped -eq 'refused') { throw "Windows did not take the keys (SendInput inserted nothing or only part): another program may be blocking input, or the screen is locked or showing a security prompt. $($r.sent) of $($r.total) were sent before that. The rest was NOT sent.$tail" }
  if ($r.stopped) { throw "Stopped: the keyboard focus left the app (the user or another window took it). $($r.sent) of $($r.total) characters were typed before that. The rest was NOT typed. Use focus_app and check the app before trying again.$tail" }
}

# ---- [no focus] element actions through the native UI Automation client (IUIAutomation2) with AutoSetFocus off (self-contained)
# The managed client used above always gives the item the keyboard focus before Invoke, Toggle, Select or Expand, and waits about 2 s for a
# window that cannot come to the front; on the person's desktop that can bring the app forward. A request with direct:true (Lumen sends it
# only when no field can be left unsaved: a field saved on focus loss needs the focus to move) takes this way instead. Compiled at the
# first such action, not at start.
$script:direct = $null   # this call's program and window, when it asked for the direct way
$script:directOk = $null
$DIRECT_CS = @'
using System; using System.Runtime.InteropServices; using System.Threading;
public static class LumenDirect {
  // Declared only as far as they are used; the unnamed members hold the places in the interface (the order is UIAutomationClient's).
  [ComImport, Guid("e22ad333-b25f-460c-83d0-0581107395c9")] class CUIAutomation8 { }
  [ComImport, Guid("34723aff-0c9d-49d0-9896-7ab52df8cd8a"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAuto {
    void a1(); void a2(); void a3();
    [return: MarshalAs(UnmanagedType.Interface)] IElement ElementFromHandle(IntPtr h); // 4
    void a5(); void a6(); void a7(); void a8(); void a9(); void a10(); void a11(); void a12(); void a13(); void a14(); void a15(); void a16(); void a17(); void a18(); void a19(); void a20();
    [return: MarshalAs(UnmanagedType.IUnknown)] object CreatePropertyCondition(int id, object value); // 21
    void a22(); void a23(); void a24(); void a25(); void a26(); void a27(); void a28(); void a29(); void a30(); void a31(); void a32(); void a33(); void a34(); void a35(); void a36(); void a37(); void a38(); void a39(); void a40(); void a41(); void a42(); void a43(); void a44(); void a45(); void a46(); void a47(); void a48(); void a49(); void a50(); void a51(); void a52(); void a53(); void a54(); void a55();
    int GetAutoSetFocus(); void SetAutoSetFocus(int v); // 56, 57
    void a58(); void a59();
    uint GetTransactionTimeout(); void SetTransactionTimeout(uint v); // 60, 61
  }
  [ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IElement {
    void e1();
    [return: MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_I4)] int[] GetRuntimeId(); // 2
    [return: MarshalAs(UnmanagedType.Interface)] IElement FindFirst(int scope, [MarshalAs(UnmanagedType.IUnknown)] object condition); // 3
    void e4(); void e5(); void e6(); void e7(); void e8(); void e9(); void e10(); void e11(); void e12(); void e13();
    [return: MarshalAs(UnmanagedType.IUnknown)] object GetCurrentPattern(int id); // 14
    void e15(); void e16(); void e17();
    int GetCurrentProcessId(); // 18
  }
  [ComImport, Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IInvoke { void Invoke(); }
  [ComImport, Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IToggle { void Toggle(); }
  [ComImport, Guid("a8efa66a-0fda-421a-9194-38021f3578ea"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ISelectionItem { void Select(); }
  [ComImport, Guid("619be086-1f4e-4ee4-bafa-210128738730"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IExpand { void Expand(); void Collapse(); void a3(); int GetState(); }

  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  public static long RootOf(long h) { return GetAncestor(new IntPtr(h), 2).ToInt64(); }

  [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
  // UI Automation keeps the "set focus first" choice of the first use in the process: the managed client used above would fix it on, so this
  // comes before it (the managed client goes on focusing as before).
  public static bool Prime() {
    bool ok = false;
    Thread t = new Thread(delegate() { try { IAuto u = (IAuto)new CUIAutomation8(); u.SetAutoSetFocus(0); u.SetTransactionTimeout(2000); ok = u.ElementFromHandle(GetDesktopWindow()) != null; } catch { } });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start(); if (!t.Join(3000)) return false; return ok;
  }

  static bool Same(int[] a, int[] b) { if (a == null || b == null || a.Length != b.Length) return false; for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false; return true; }

  // Acts on one element with UI Automation's "set focus first" turned off. chain: the runtime ids from the element of the window hwnd down to
  // the item. -> "invoke" | "toggle" | "select" | "expand" | "none" (no such pattern) | "pending" (sent, not finished) |
  // "unavailable" (the interface could not be made: nothing sent) | "refused:why" (nothing sent) | "failed:why" (it may have been done).
  public static string Run(long hwnd, object[] chain, int[] pids, bool expand) {
    string result = null; bool sent = false, cancelled = false; object gate = new object();
    ManualResetEvent sending = new ManualResetEvent(false), done = new ManualResetEvent(false);
    Thread t = new Thread(delegate() {
      try {
        IAuto uia;
        try { uia = (IAuto)new CUIAutomation8(); uia.SetAutoSetFocus(0); if (uia.GetAutoSetFocus() != 0) { result = "unavailable"; return; } } catch { result = "unavailable"; return; }
        uia.SetTransactionTimeout(3000); // the lookup: a hung program or an enormous list is given up on, before anything is sent
        DateTime end = DateTime.UtcNow.AddMilliseconds(4000);
        IElement el = uia.ElementFromHandle(new IntPtr(hwnd));
        if (!Same(el.GetRuntimeId(), (int[])chain[0])) { result = "refused:that window is not the one the item was read in"; return; }
        for (int i = 1; i < chain.Length; i++) {
          el = el.FindFirst(2, uia.CreatePropertyCondition(30000, chain[i])); // 2 = children only; 30000 = RuntimeId
          if (el == null) { result = "refused:exactly that item was not found"; return; }
          if (DateTime.UtcNow > end) { result = "refused:finding the item took too long"; return; }
        }
        if (Array.IndexOf(pids, el.GetCurrentProcessId()) < 0) { result = "refused:the item belongs to another program"; return; }
        uia.SetTransactionTimeout(20000);
        string how = "none"; Action act = null; object p;
        if ((p = el.GetCurrentPattern(10000)) != null) { IInvoke x = (IInvoke)p; how = "invoke"; act = delegate { x.Invoke(); }; }
        else if ((p = el.GetCurrentPattern(10015)) != null) { IToggle x = (IToggle)p; how = "toggle"; act = delegate { x.Toggle(); }; }
        else if ((p = el.GetCurrentPattern(10010)) != null) { ISelectionItem x = (ISelectionItem)p; how = "select"; act = delegate { x.Select(); }; }
        else if (expand && (p = el.GetCurrentPattern(10005)) != null) { IExpand x = (IExpand)p; bool open = x.GetState() == 1; how = "expand"; act = delegate { if (open) x.Collapse(); else x.Expand(); }; }
        if (act == null) { result = "none"; return; }
        lock (gate) { if (cancelled) return; sent = true; sending.Set(); }
        act();
        result = how;
      } catch (Exception e) { result = (sent ? "failed:" : "refused:") + e.Message; }
      finally { done.Set(); }
    });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start();
    if (WaitHandle.WaitAny(new WaitHandle[] { sending, done }, 5000) == WaitHandle.WaitTimeout) {
      lock (gate) { if (!sent) { cancelled = true; return "refused:the program did not answer in time"; } }
    }
    if (!done.WaitOne(3500)) return "pending";
    return result;
  }
}
'@
function Ensure-Direct {
  if ($script:directOk -eq $null) { try { Add-Type -TypeDefinition $DIRECT_CS; $script:directOk = $true } catch { $script:directOk = $false } }
  return $script:directOk
}
# Before the first request (not at start, which has its own time limit): see LumenDirect.Prime.
$script:primed = $null
function Prime-Direct {
  if ($script:primed -ne $null) { return }
  $script:primed = [bool]((Ensure-Direct) -and [LumenDirect]::Prime())
}
function Use-Direct($req, $t) {
  if ($req['direct'] -and $script:primed) { $script:direct = @{ pids = [int[]]$t.pids; hwnd = [int64]$req['hwnd']; req = $req; t = $t } }
}
# The item's runtime ids from the nearest real window down to it, so the native client finds that very item and searches only each parent's children.
function Get-Chain($e) {
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $ids = New-Object System.Collections.Generic.List[object]
  $cur = $e
  for ($i = 0; $i -lt 40 -and $cur -ne $null; $i++) {
    $ids.Insert(0, [int[]]$cur.GetRuntimeId())
    $h = [int64]$cur.Current.NativeWindowHandle
    if ($h -ne 0) { return @{ hwnd = $h; chain = [object[]]$ids.ToArray() } }
    $cur = $walker.GetParent($cur)
  }
  return $null
}
# -> the pattern used, 'none', 'pending', or $null when the native interface cannot be made (nothing sent: the older way may run).
function Invoke-Direct($e, [bool]$expand) {
  if (-not (Ensure-Direct)) { return $null }
  $d = $script:direct
  $no = 'Nothing was done: '
  try { $c = Get-Chain $e } catch { throw ($no + 'the item is gone. Read the app again.') }
  Ensure-Native
  if ($c -eq $null) { throw ($no + 'the window of that item was not found. Read the app again.') }
  if ($d.pids -notcontains [int][LumenNative]::OwnerPid($c.hwnd)) { throw ($no + 'the item''s window belongs to another program. Read the app again.') }
  $root = [LumenDirect]::RootOf($c.hwnd)
  if ($root -ne $d.hwnd -and @(Get-Popups $d.req $d.t) -notcontains $root) { throw ($no + 'the item is in another window now. Read the app again.') }
  $r = [string][LumenDirect]::Run($c.hwnd, $c.chain, $d.pids, $expand)
  if ($r -eq 'unavailable') { $script:directOk = $false; return $null }
  if ($r.StartsWith('refused:')) { throw ($no + $r.Substring(8) + '. Read the app again.') }
  if ($r.StartsWith('failed:')) { throw ('Windows reported an error while doing it, so it may or may not have happened. It was not tried again: read the app before anything else. ' + $r.Substring(7)) }
  return $r
}

# Invoke, Toggle, Select (and Expand when asked) on an element, on its own thread: Invoke can wait for a dialog it opens to close, so the
# answer comes after a moment either way ('pending'). 'none': the element has none of these.
function Invoke-Patterns($e, [bool]$expand) {
  if ($script:direct) { $direct = Invoke-Direct $e $expand; if ($direct -ne $null) { return $direct } }
  $ps = [PowerShell]::Create()
  if ($script:rs -and $script:rs.RunspaceStateInfo.State -eq 'Opened' -and $script:rs.RunspaceAvailability -eq 'Available') { $ps.Runspace = $script:rs }
  [void]$ps.AddScript({
    param($e, $expand)
    $p = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); return 'invoke' }
    if ($e.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); return 'toggle' }
    if ($e.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); return 'select' }
    if ($expand -and $e.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { if ($p.Current.ExpandCollapseState -eq 'Expanded') { $p.Collapse() } else { $p.Expand() }; return 'expand' }
    return 'none'
  }).AddArgument($e).AddArgument($expand)
  $async = $ps.BeginInvoke()
  if (-not $async.AsyncWaitHandle.WaitOne(3500)) { return 'pending' }
  $method = [string]($ps.EndInvoke($async) | Select-Object -Last 1)
  $ps.Dispose()
  return $method
}

# Where an element is in its window, as fractions of the window (both rectangles come from UI Automation, so the display scale cancels out):
# Lumen draws the AI's cursor there (cursor.js). Empty when either rectangle is unknown.
function Frac-Of($e, $win) {
  try {
    $b = $e.Current.BoundingRectangle; $w = $win.Current.BoundingRectangle
    if ($b.IsEmpty -or $w.IsEmpty -or $w.Width -le 0 -or $w.Height -le 0) { return @{} }
    $fx = ($b.X + [Math]::Min($b.Width / 2, 40) - $w.X) / $w.Width; $fy = ($b.Y + $b.Height / 2 - $w.Y) / $w.Height
    if ($fx -lt 0 -or $fx -gt 1 -or $fy -lt 0 -or $fy -gt 1) { return @{} }
    return @{ fx = [Math]::Round($fx, 4); fy = [Math]::Round($fy, 4) }
  } catch { return @{} }
}

function Cmd-Invoke($req) {
  $t = Get-Target $req
  $e = Get-El $req['el'] $req['expect']
  if (-not $e.Current.IsEnabled) { throw 'That item is disabled.' }
  $at = Frac-Of $e $t.el
  Use-Direct $req $t
  $method = Invoke-Patterns $e $true
  if ($method -eq 'pending') { return @{ method = 'invoke'; note = 'It is still working or opened a dialog that waits for an answer. Read the app again.'; fx = $at.fx; fy = $at.fy } }
  if ($method -ne 'none') { return @{ method = $method; fx = $at.fx; fy = $at.fy } }
  # No pattern: focus it and press Enter (what a keyboard user would do), guarded like any other keys.
  Bring-Forward $req
  $e.SetFocus(); Start-Sleep -Milliseconds 80
  $r = Send-Guarded @(@{ keys = '{ENTER}'; n = 1 }) $t.pids $req
  Refuse-Partial $r
  return @{ method = 'keys'; fx = $at.fx; fy = $at.fy }
}

function Cmd-SetText($req) {
  $t = Get-Target $req
  $e = Get-El $req['el'] $req['expect']
  $text = [string]$req['text']
  $at = Frac-Of $e $t.el
  $vp = $null
  $forceKeys = ($TEST -and $req['forceKeys'])
  if (-not $forceKeys -and $e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp) -and -not $vp.Current.IsReadOnly) {
    if ($req['append']) { $text = [string]$vp.Current.Value + $text }
    $vp.SetValue($text)
    $method = 'value'
    $res = @{ method = $method }
    try { if (([string]$vp.Current.Value -replace "`r`n|`r", "`n") -cne ($text -replace "`r`n|`r", "`n")) { $res['differs'] = $true } } catch { $res['unchecked'] = $true }
  } else {
    if ($text.Length -gt 500) { throw 'This field has no way to be set directly, and typing key by key is limited to 500 characters. Type it in smaller parts.' }
    $posted = $false
    if ((User-Busy) -or (Test-Background $req $t.pids)) { try { $e.SetFocus() } catch { }; $posted = Try-PostText $req $t.pids $text }
    if ($posted) { $method = 'post'; $res = @{ method = $method } }
    else {
      if (-not (Test-Scripted $req)) {
        Bring-Forward $req
        $e.SetFocus()
      }
      Start-Sleep -Milliseconds 100
      $r = Send-Guarded (Split-Text $text) $t.pids $req
      Refuse-Partial $r
      $method = 'keys'
      $res = @{ method = $method; sink = $r.sink }
    }
  }
  if ($req['submit']) {
    if (Try-PostText $req $t.pids "`r") { }
    else {
      Bring-Forward $req
      $e.SetFocus(); Start-Sleep -Milliseconds 60
      $r2 = Send-Guarded @(@{ keys = '{ENTER}'; n = 1 }) $t.pids $req
      Refuse-Partial $r2
    }
  }
  $res['fx'] = $at.fx; $res['fy'] = $at.fy
  return $res
}

# True when the approved program does not have the front: its keys then go to it in the background, so nothing is brought forward or taken from the person.
function Test-Background($req, $pids) {
  if ($TEST) { return [bool]($req['test'] -and $req['test']['background']) }
  Ensure-Native
  return ($pids -notcontains [int][LumenNative]::ForegroundPid())
}

function Cmd-Keys($req) {
  $t = Get-Target $req
  if ($req['specs'] -and (Test-Background $req $t.pids)) {
    $f = [LumenNative]::FocusOf([int64]$req['hwnd'])
    # (a test's window was never activated, so none of its controls has the keyboard: the window stands in, with no control to verify)
    $faked = [bool](-not $f -and $TEST)
    if ($faked) { $f = [int64]$req['hwnd'] }
    if ($f -and ($t.pids -contains [int][LumenNative]::OwnerPid($f))) {
      if ([LumenNative]::IsPasswordEdit($f)) { throw 'Stopped: the keyboard focus is in a password field, which the AI never types into.' }
    }
    if ($f -and ($t.pids -contains [int][LumenNative]::OwnerPid($f)) -and ($faked -or (Test-PostSafe $f))) {
      $n = 0
      foreach ($s in $req['specs']) {
        if ($n -and -not [LumenNative]::Alive($f)) { break } # (the window closed on an earlier key: what was sent is sent)
        # A chord can move the focus (Tab into a password box): each one is checked again.
        if ($n -and -not $faked) { $f = [LumenNative]::FocusOf([int64]$req['hwnd']); if (-not $f -or -not (Test-PostSafe $f)) { if (-not [LumenNative]::Alive([int64]$req['hwnd'])) { break }; throw "Stopped: the keyboard focus moved to something that could not be verified as safe to send to in the background. $n of $(@($req['specs']).Count) keys were sent. Read the app before sending the rest." } }
        $mods = @($s['mods'])
        # A posted shortcut's Ctrl / Alt / Shift are held only for a moment: a program that is not answering would read the bare key later.
        if ($mods.Count -and -not [LumenNative]::Responds([int64]$req['hwnd'], 500)) { throw "The app is busy (it is not answering Windows), so the shortcut was not sent: it could have arrived as a plain key. $n of $(@($req['specs']).Count) were sent. Wait, then try again." }
        $rc = 0
        if (-not ($TEST -and $req['test'] -and $req['test']['refuse'])) { $rc = [LumenNative]::PostChord([int64]$req['hwnd'], $f, [string]$s['key'], ($mods -contains 'ctrl'), ($mods -contains 'shift'), ($mods -contains 'alt')) }
        if ($rc -eq 0) { throw "Windows did not accept the key as a window message. $n of $(@($req['specs']).Count) were sent." }
        $n++
      }
      return (Busy-Note $req @{ sent = $n; method = 'post' })
    }
  }
  if (-not (Test-Scripted $req)) {
    Bring-Forward $req
    try { $t.el.SetFocus() } catch { }
  }
  Start-Sleep -Milliseconds 120
  $pieces = New-Object System.Collections.ArrayList
  $i = 0; foreach ($k in $req['chords']) { $sp = $null; if ($req['specs'] -and $i -lt @($req['specs']).Count) { $sp = @($req['specs'])[$i] }; $i++; [void]$pieces.Add(@{ keys = [string]$k; n = 1; spec = $sp }) }
  $r = Send-Guarded $pieces $t.pids $req
  Refuse-Partial $r
  return @{ sent = $r.sent; sink = $r.sink }
}

function Cmd-Shot($req) {
  $t = Get-Target $req
  Ensure-Native
  $popups = [long[]]@()
  if ($req['popups']) { $popups = [long[]]@(Get-Popups $req $t) }
  $s = [LumenNative]::Capture([int64]$req['hwnd'], [int]$req['w'], [int64]$req['q'], $popups)
  if ($s -eq $null) { return @{ image = $null } }
  return @{ image = $s.Image; w = $s.W; h = $s.H; rw = $s.RW; rh = $s.RH; ox = $s.OX; oy = $s.OY; uw = $s.UW; uh = $s.UH; pops = $s.Pops; popIds = $s.PopIds }
}

# Typing into whatever has the keyboard focus in the approved program (a field the AI clicked with click_at, which UI Automation may not list).
# The same guard as every other key: before each piece the foreground and the focus must be the approved program's, and never a password field.
function Cmd-TypeFocus($req) {
  $t = Get-Target $req
  $text = [string]$req['text']
  if ($text.Length -gt 500) { throw 'Typing without an item id is limited to 500 characters a call. Type it in smaller parts.' }
  if (Try-PostText $req $t.pids $text) {
    if ($req['submit'] -and -not (Try-PostText $req $t.pids "`r")) { throw 'The text was sent, but Enter was not: the keyboard focus had moved. Read the app before pressing it.' }
    return (Busy-Note $req @{ method = 'post' })
  }
  Bring-Forward $req   # (the focus inside the app stays where click_at put it)
  $r = Send-Guarded (Split-Text $text) $t.pids $req
  Refuse-Partial $r
  if ($req['submit']) { $r2 = Send-Guarded @(@{ keys = '{ENTER}'; n = 1 }) $t.pids $req; Refuse-Partial $r2 }
  return @{ method = 'keys'; sink = $r.sink }
}

# click_at, drag and scroll. The points are in the pixels of the last screenshot_app picture (pw x ph) of a window that was rw x rh then;
# they are mapped onto the window where it is now. Nothing is sent unless every point is inside the window AND the window at that screen
# point belongs to the approved program (so a click can never land in another app, a blocked one, or Lumen's banner). If another window
# covers a point, the app is raised once and checked again.
function Cmd-Mouse($req) {
  $t = Get-Target $req
  Ensure-Native
  $hwnd = [int64]$req['hwnd']
  $r = [LumenNative]::Rect($hwnd)
  if ($r -eq $null) { throw 'That window is minimized or hidden. Use focus_app, then screenshot_app.' }
  $w = $r[2] - $r[0]; $h = $r[3] - $r[1]
  if ($w -le 0 -or $h -le 0) { throw 'That window is minimized or hidden. Use focus_app, then screenshot_app.' }
  if ([Math]::Abs($w - [int]$req['rw']) -gt 2 -or [Math]::Abs($h - [int]$req['rh']) -gt 2) { throw 'The window changed size since the last screenshot_app, so the point would be wrong. Take a new screenshot first.' }
  $pw = [double]$req['pw']; $ph = [double]$req['ph']
  if ($pw -le 0 -or $ph -le 0) { throw 'Take a screenshot_app first.' }
  # The picture may be larger than the window (an open menu that reaches past it): ox, oy, uw, uh say which part of the screen it showed.
  $ox = [int]$req['ox']; $oy = [int]$req['oy']; $uw = [int]$req['uw']; $uh = [int]$req['uh']
  if ($uw -le 0 -or $uh -le 0) { $ox = 0; $oy = 0; $uw = $w; $uh = $h }
  $popups = @(); foreach ($ph0 in @(Get-Popups $req $t)) { $pr = [LumenNative]::Bounds($ph0); if ($pr -ne $null) { $popups += @{ h = $ph0; r = $pr } } }
  $old = @($req['pops']); $oldIds = @($req['popIds'])
  $pts = New-Object System.Collections.ArrayList
  $on = New-Object System.Collections.ArrayList # per point: the open menu or pop-up it is on, 0 for the window itself
  foreach ($p in $req['points']) {
    $sx = $r[0] + $ox + [int][Math]::Floor(([double]$p[0] + 0.5) * $uw / $pw)
    $sy = $r[1] + $oy + [int][Math]::Floor(([double]$p[1] + 0.5) * $uh / $ph)
    $sx = [Math]::Min([Math]::Max($sx, $r[0] + $ox), $r[0] + $ox + $uw - 1); $sy = [Math]::Min([Math]::Max($sy, $r[1] + $oy), $r[1] + $oy + $uh - 1)
    $pop = 0; foreach ($q in $popups) { if ($sx -ge $q.r[0] -and $sx -lt $q.r[2] -and $sy -ge $q.r[1] -and $sy -lt $q.r[3]) { $pop = $q.h; break } }
    if ($pop -and -not $req['popups']) { throw 'That point is under a browser pop-up (an extension, autofill or a menu), which the AI does not use, so nothing was sent. Use the browser tools, or ask the user.' }
    $was = -1; for ($i = 0; $i * 4 + 3 -lt $old.Count; $i++) { if ($sx - $r[0] -ge $old[4 * $i] -and $sy - $r[1] -ge $old[4 * $i + 1] -and $sx - $r[0] -lt $old[4 * $i + 2] -and $sy - $r[1] -lt $old[4 * $i + 3]) { $was = $i; break } }
    if ($pop) {
      $same = $was -ge 0 -and [int64]$oldIds[$was] -eq [int64]$pop
      if ($same) { $now = @($popups | Where-Object { $_.h -eq $pop })[0].r; for ($k = 0; $k -lt 4; $k++) { if ([Math]::Abs($now[$k] - $r[$k % 2] - $old[4 * $was + $k]) -gt 2) { $same = $false } } }
      if (-not $same) { throw 'A menu or pop-up that was not at that point in the screenshot is there now, so nothing was sent. Take a new screenshot first.' }
    } else {
      if ($was -ge 0) { throw 'The menu or pop-up that was at that point in the screenshot has closed or moved, so nothing was sent. Take a new screenshot first.' }
      if ($sx -lt $r[0] -or $sx -ge $r[2] -or $sy -lt $r[1] -or $sy -ge $r[3]) { throw 'That point is outside the app''s window and its open menus, so nothing was sent. Take a new screenshot first.' }
    }
    [void]$pts.Add(@($sx, $sy)); [void]$on.Add($pop)
  }
  $covered = { foreach ($q in $pts) { if ($t.pids -notcontains [int][LumenNative]::PidAt($q[0], $q[1])) { return $true } }; return $false }
  $button = [string]$req['button']; if (@('left', 'right', 'middle') -notcontains $button) { $button = 'left' }
  $sink = New-Object System.Collections.ArrayList
  $sinking = ($TEST -and $req['test'] -and $req['test']['sink'])
  $p0 = $pts[0]
  # Three ways, tried in this order by Lumen (src/desktop/index.js), one call each: 'uia' and 'post' never move the person's pointer;
  # 'real' does, and Lumen puts it back. A way that does not fit answers skip (with why) and nothing is sent.
  $via = [string]$req['via']; if (@('uia', 'post', 'real') -notcontains $via) { $via = 'real' }
  if ($via -eq 'uia') { return Mouse-Uia $req $t $pts $button $covered $on[0] }
  if ($via -eq 'post') { return Mouse-Post $req $t $pts $button $sink $sinking $on[0] }
  Wait-User   # (the real pointer is the person's: never while they are using it)
  if (-not $sinking -and (& $covered)) { if (-not $script:prevFg) { $script:prevFg = [LumenNative]::Foreground() }; [void][LumenNative]::RaiseHard($hwnd); Start-Sleep -Milliseconds 150 }
  if (-not $sinking -and (& $covered)) { throw 'Another window covers that point, so nothing was clicked. Use focus_app to bring the app forward, then take a new screenshot.' }
  # Once a button or the wheel has gone, a later refusal does not mean nothing happened: a window that closed on it is reported as that.
  $st = @{ pressed = $false; closed = $false }
  $do = { param($op, $a, $b)
    if ($st.closed) { return }
    $ok = $true
    if ($sinking) { if ($req['test']['refuse']) { $ok = $false } else { [void]$sink.Add("$op $a $b") } } else { switch ($op) { 'move' { $ok = [LumenNative]::Move($a, $b) } 'down' { $ok = [LumenNative]::Button($a, $true) } 'up' { $ok = [LumenNative]::Button($a, $false) } 'wheel' { $ok = [LumenNative]::Wheel($a, $b) } }; Note-Own }
    if (-not $ok) {
      if (-not $st.pressed) { throw 'Windows did not take the mouse input (SendInput inserted nothing): another program may be blocking input, or the screen is locked or showing a security prompt. Nothing was clicked.' }
      if (-not [LumenNative]::Alive($hwnd)) { $st.closed = $true; return }
      throw 'The press was sent, then Windows refused the rest of the mouse input (SendInput), so it may have partly happened. Take a new screenshot before doing anything else.'
    }
    if ($op -eq 'down' -or $op -eq 'wheel') { $st.pressed = $true }
  }
  switch ([string]$req['op']) {
    'click' {
      & $do 'move' $p0[0] $p0[1]; Start-Sleep -Milliseconds 40
      $n = 1; if ($req['double']) { $n = 2 }
      for ($i = 0; $i -lt $n; $i++) { & $do 'down' $button 0; & $do 'up' $button 0; Start-Sleep -Milliseconds 40 }
    }
    'drag' {
      $p1 = $pts[1]
      & $do 'move' $p0[0] $p0[1]; Start-Sleep -Milliseconds 40
      & $do 'down' $button 0; Start-Sleep -Milliseconds 80
      try {
        for ($i = 1; $i -le 12; $i++) { & $do 'move' ([int]($p0[0] + ($p1[0] - $p0[0]) * $i / 12)) ([int]($p0[1] + ($p1[1] - $p0[1]) * $i / 12)); Start-Sleep -Milliseconds 16 }
        Start-Sleep -Milliseconds 60
      } finally { & $do 'up' $button 0 } # (the button is never left down)
    }
    'scroll' {
      & $do 'move' $p0[0] $p0[1]; Start-Sleep -Milliseconds 40
      $dy = [int]$req['dy']; $dx = [int]$req['dx']
      if ($dy) { & $do 'wheel' (-120 * $dy) $false }
      if ($dx) { & $do 'wheel' (120 * $dx) $true }
    }
    default { throw "Unknown mouse action $($req['op'])" }
  }
  Start-Sleep -Milliseconds 120
  return @{ method = 'mouse'; at = $pts.ToArray(); sink = $sink.ToArray(); closed = (-not [LumenNative]::Alive($hwnd)) }
}

# 'uia': a single left click, or a scroll, done through UI Automation on the element at the point (the person's pointer never moves).
# Only where the approved program is what shows at the point, never on a password field, and only Invoke / Toggle / Select for a click
# (a text field is left to 'post', which puts the caret where the click is) and ScrollPattern for a scroll. Anything else: skip.
function Mouse-Uia($req, $t, $pts, $button, $covered, $popup) {
  $op = [string]$req['op']
  if ($op -eq 'drag') { return @{ skip = 'a drag has no UI Automation pattern' } }
  if ($op -eq 'click' -and ($button -ne 'left' -or $req['double'])) { return @{ skip = 'only a single left click has a UI Automation pattern' } }
  $p0 = $pts[0]
  $el = $null
  $pt = New-Object System.Windows.Point($p0[0], $p0[1])
  # Another window in front of the point (the person is working in it): the element is found inside the app's own window instead of at the screen
  # point, so the app can be worked in the background.
  if (& $covered) { $el = $t.el } else { try { $el = $A::FromPoint($pt) } catch { } }
  if ($popup -and (& $covered)) { try { $el = Win-Element $popup } catch { $el = $null } }
  if ($el -eq $null) { return @{ skip = 'no element at the point' } }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  # FromPoint can stop at a host pane (a WinUI island such as Windows 11 Notepad's tab strip): go down to the deepest child whose rectangle holds the point.
  for ($d = 0; $d -lt 12; $d++) {
    $next = $null; $c = $null; $n = 0
    try { $c = $walker.GetFirstChild($el) } catch { }
    while ($c -ne $null -and $n -lt 200) { try { $b = $c.Current.BoundingRectangle; if (-not $b.IsEmpty -and $b.Contains($pt)) { $next = $c; break } } catch { }; try { $c = $walker.GetNextSibling($c) } catch { $c = $null }; $n++ }
    if ($next -eq $null) { break }
    $el = $next
  }
  try { if ($t.pids -notcontains [int]$el.Current.ProcessId) { return @{ skip = 'the element belongs to another program' } } } catch { return @{ skip = 'the element is gone' } }
  if (Test-PwElement $el) { return @{ skip = 'a password field' } }
  if ($op -eq 'scroll') {
    $dy = [int]$req['dy']; $dx = [int]$req['dx']
    $cur = $el
    for ($i = 0; $i -lt 8 -and $cur -ne $null; $i++) {
      $sp = Pat $cur ([System.Windows.Automation.ScrollPattern]::Pattern)
      if ($sp -ne $null -and ((-not $dy) -or $sp.Current.VerticallyScrollable) -and ((-not $dx) -or $sp.Current.HorizontallyScrollable)) {
        $no = [System.Windows.Automation.ScrollAmount]::NoAmount
        for ($k = 0; $k -lt 3 * [Math]::Abs($dy); $k++) { $sp.Scroll($no, $(if ($dy -gt 0) { [System.Windows.Automation.ScrollAmount]::SmallIncrement } else { [System.Windows.Automation.ScrollAmount]::SmallDecrement })) }
        for ($k = 0; $k -lt 3 * [Math]::Abs($dx); $k++) { $sp.Scroll($(if ($dx -gt 0) { [System.Windows.Automation.ScrollAmount]::SmallIncrement } else { [System.Windows.Automation.ScrollAmount]::SmallDecrement }), $no) }
        return @{ method = 'uia-scroll'; at = $pts.ToArray() }
      }
      try { $cur = $walker.GetParent($cur) } catch { $cur = $null }
      if ($cur -ne $null -and $t.pids -notcontains [int]$cur.Current.ProcessId) { break }
    }
    return @{ skip = 'nothing scrollable through UI Automation at the point' }
  }
  # A click on a label or icon inside a button or list item counts as a click on that item: up to two such parents are asked.
  $cur = $el
  for ($i = 0; $i -lt 3 -and $cur -ne $null; $i++) {
    if (-not $cur.Current.IsEnabled) { return @{ skip = 'the element is disabled' } }
    Use-Direct $req $t
    $m = Invoke-Patterns $cur $false
    if ($m -eq 'pending') { return @{ method = 'uia-invoke'; at = $pts.ToArray(); note = 'It is still working or opened a dialog that waits for an answer.' } }
    if ($m -ne 'none') { return @{ method = "uia-$m"; at = $pts.ToArray() } }
    $ct = ($cur.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
    if (@('Text', 'Image') -notcontains $ct) { break }
    try { $cur = $walker.GetParent($cur) } catch { $cur = $null }
    if ($cur -ne $null -and $t.pids -notcontains [int]$cur.Current.ProcessId) { break }
  }
  return @{ skip = 'the element at the point has no Invoke, Toggle or Select' }
}

# Windows whose input comes from the system pointer only, not from window messages: Store (UWP / WinUI) content and input sites.
$REALONLY = @('Windows.UI.Core.CoreWindow', 'ApplicationFrameInputSinkWindow', 'Windows.UI.Input.InputSite.WindowClass', 'Microsoft.UI.Content.DesktopChildSiteBridge', 'InputSite')

# 'post': the click, drag or wheel as window messages posted to the approved window's own child at the point (found from the app's window
# down, so it reaches the app even under another window, and never another program). The person's pointer never moves.
function Mouse-Post($req, $t, $pts, $button, $sink, $sinking, $popup) {
  $hwnd = [int64]$req['hwnd']
  $p0 = $pts[0]
  if ($popup) {
    # An open menu reads where the real pointer is, not where a posted message says.
    if ([LumenNative]::ClassOf($popup) -eq '#32768') { return @{ skip = 'an open menu takes only the real pointer: click its item by id from read_app, or use real_mouse' } }
    $hwnd = [int64]$popup
  }
  $h = [LumenNative]::DeepChild($hwnd, $p0[0], $p0[1])
  if ($t.pids -notcontains [int][LumenNative]::OwnerPid($h)) { return @{ skip = 'the window at the point belongs to another program' } }
  $cls = [LumenNative]::ClassOf($h)
  if ($REALONLY -contains $cls) { return @{ skip = "this app takes only real mouse input ($cls)" } }
  $msg = @{ left = @(0x0201, 0x0202, 0x0203, 0x0001); right = @(0x0204, 0x0205, 0x0206, 0x0002); middle = @(0x0207, 0x0208, 0x0209, 0x0010) }[$button]
  $st = @{ pressed = $false; closed = $false }
  $post = { param($m, $wp, $x, $y, $screen)
    if ($st.closed) { return }
    $err = 0
    if ($sinking) { if ($req['test']['refuse']) { $err = 5 } else { [void]$sink.Add("post $m $wp $x $y") } } elseif ($screen) { $err = [LumenNative]::PostScreen($h, $m, $wp, $x, $y) } else { $err = [LumenNative]::PostClient($h, $m, $wp, $x, $y) }
    if ($err) {
      $why = "error $err"; if ($err -eq 5) { $why = 'access denied' }
      if (-not $st.pressed) { throw "Windows did not accept the window message ($why), so the action was not done." }
      if (-not [LumenNative]::Alive($h)) { $st.closed = $true; return }
      throw "The press was sent, then Windows did not accept the next window message ($why), so it may have partly happened. Take a new screenshot before doing anything else."
    }
    if (@(0x0201, 0x0203, 0x0204, 0x0206, 0x0207, 0x0209, 0x020A, 0x020E) -contains $m) { $st.pressed = $true }
  }
  switch ([string]$req['op']) {
    'click' {
      & $post 0x0200 0 $p0[0] $p0[1] $false
      & $post $msg[0] $msg[3] $p0[0] $p0[1] $false; & $post $msg[1] 0 $p0[0] $p0[1] $false
      if ($req['double']) { Start-Sleep -Milliseconds 40; & $post $msg[2] $msg[3] $p0[0] $p0[1] $false; & $post $msg[1] 0 $p0[0] $p0[1] $false }
    }
    'drag' {
      $p1 = $pts[1]
      & $post 0x0200 0 $p0[0] $p0[1] $false
      & $post $msg[0] $msg[3] $p0[0] $p0[1] $false; Start-Sleep -Milliseconds 40
      for ($i = 1; $i -le 12; $i++) { & $post 0x0200 $msg[3] ([int]($p0[0] + ($p1[0] - $p0[0]) * $i / 12)) ([int]($p0[1] + ($p1[1] - $p0[1]) * $i / 12)) $false; Start-Sleep -Milliseconds 16 }
      & $post $msg[1] 0 $p1[0] $p1[1] $false
    }
    'scroll' {
      $dy = [int]$req['dy']; $dx = [int]$req['dx']
      if ($dy) { & $post 0x020A ([uint32](((-120 * $dy) -band 0xffff) * 65536)) $p0[0] $p0[1] $true }
      if ($dx) { & $post 0x020E ([uint32](((120 * $dx) -band 0xffff) * 65536)) $p0[0] $p0[1] $true }
    }
    default { throw "Unknown mouse action $($req['op'])" }
  }
  Start-Sleep -Milliseconds 120
  $answer = @{ method = 'post'; at = $pts.ToArray(); sink = $sink.ToArray(); popup = [bool]$popup }
  if ($st.closed -or -not [LumenNative]::Alive($h)) { $answer['closed'] = $true; return $answer }
  return (Busy-Note $req $answer)
}

# The card's live picture. The caller names the window, the program it was approved for and the title it was approved with. Every call checks
# that the window is still owned by that process; every verify call (about once a second) checks the program fully, as every other call does.
# A window whose title is not the approved one is NOT captured: its title is returned, the caller judges it, and asks again.
function Cmd-Frame($req) {
  Ensure-Native
  $hwnd = [int64]$req['hwnd']
  $owner = [LumenNative]::OwnerPid($hwnd)
  if ($owner -eq 0) { throw 'That window is gone.' }
  if ([int]$req['pid'] -ne [int]$owner) { throw 'That window now belongs to a different program. Call list_apps again.' }
  if ($req['verify']) { $null = Get-Target $req }
  $title = [LumenNative]::Title($hwnd)
  if ($title -ne [string]$req['title']) { return @{ retitle = $title } }
  $f = [LumenNative]::Frame($hwnd, [int]$req['w'], [int64]$req['q'], [bool]$req['reset'])
  if ($f.Skip) { return @{ skip = [string]$f.Skip } }
  if ($f.Same) { return @{ same = $true; ms = [int64]$f.Ms } }
  return @{ image = $f.Image; w = [int]$f.W; h = [int]$f.H; ms = [int64]$f.Ms }
}

# ---- opening an app: only what `resolve` found (a Start menu shortcut or an App Paths entry); never a path or arguments from the request
function Cmd-Resolve($req) {
  $want = ([string]$req['name']).Trim().ToLowerInvariant()
  if (-not $want) { throw 'No app name.' }
  $found = New-Object System.Collections.ArrayList
  $dirs = @([Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Programs'))
  $sh = New-Object -ComObject WScript.Shell
  foreach ($d in $dirs) {
    if (-not $d -or -not (Test-Path $d)) { continue }
    foreach ($f in (Get-ChildItem -Path $d -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue)) {
      $base = $f.BaseName.ToLowerInvariant()
      if ($base -eq $want -or $base.StartsWith($want)) {
        $target = ''
        try { $target = $sh.CreateShortcut($f.FullName).TargetPath } catch { }
        $key = [Guid]::NewGuid().ToString('N')
        $script:launchable[$key] = $f.FullName
        [void]$found.Add(@{ key = $key; name = $f.BaseName; exe = $target; via = 'start menu'; exact = ($base -eq $want) })
      }
    }
  }
  foreach ($root in @('HKLM:', 'HKCU:')) {
    $k = "$root\Software\Microsoft\Windows\CurrentVersion\App Paths\$want.exe"
    try {
      if (Test-Path $k) {
        $exe = (Get-ItemProperty $k).'(default)'
        if ($exe) { $key = [Guid]::NewGuid().ToString('N'); $script:launchable[$key] = $exe; [void]$found.Add(@{ key = $key; name = $want; exe = $exe; via = 'app paths'; exact = $true }) }
      }
    } catch { }
  }
  return @{ found = $found.ToArray() }
}

function Cmd-Launch($req) {
  $path = $script:launchable[[string]$req['key']]
  if (-not $path) { throw 'That app was not found by resolve.' }
  $file = [string]$req['file']
  if (-not $file) { Start-Process -FilePath $path; return @{ started = $true } }
  # A document: the program is started with the file as its one argument (no shell). A Start menu shortcut is followed to the program it points at.
  if ($path -like '*.lnk') { $sh = New-Object -ComObject WScript.Shell; $path = $sh.CreateShortcut($path).TargetPath }
  if (-not $path -or $path -notlike '*.exe' -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'That app is not a program that can be given a file.' }
  if (-not [System.IO.Path]::IsPathRooted($file) -or $file.StartsWith('\') -or -not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'That file path is not valid.' }
  Start-Process -FilePath $path -ArgumentList ('"' + $file.Replace('"', '') + '"')
  return @{ started = $true }
}

function Handle($req) {
  $script:prevFg = 0
  $script:direct = $null
  Prime-Direct
  try { return (Handle-Cmd $req) } finally { if ($script:prevFg -and @('keys', 'settext', 'invoke', 'typefocus', 'mouse') -contains [string]$req['cmd']) { Restore-Fg $req } else { $script:prevFg = 0 } }
}

function Handle-Cmd($req) {
  switch ([string]$req['cmd']) {
    'ping' { return @{ pong = $true } }
    'apps' { return Cmd-Apps $req }
    'focus' { return Cmd-Focus $req }
    'tree' { return Cmd-Tree $req }
    'probe' { return Cmd-Probe $req }
    'invoke' { return Cmd-Invoke $req }
    'settext' { return Cmd-SetText $req }
    'keys' { return Cmd-Keys $req }
    'shot' { return Cmd-Shot $req }
    'mouse' { return Cmd-Mouse $req }
    'typefocus' { return Cmd-TypeFocus $req }
    'frame' { return Cmd-Frame $req }
    'resolve' { return Cmd-Resolve $req }
    'launch' { return Cmd-Launch $req }
    'quit' { exit 0 }
    default { throw "Unknown command $($req['cmd'])" }
  }
}

Send @{ t = 'hello'; v = 1; pid = $PID }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  $rid = $null
  try {
    $req = $ser.DeserializeObject($line)
    $rid = $req['id']
    $all = @(Handle $req)
    $res = $all[$all.Count - 1]
    if ($res -isnot [System.Collections.IDictionary]) { $res = @{} }
    $res['id'] = $rid
    $res['ok'] = $true
    Send $res
  } catch {
    Send @{ id = $rid; ok = $false; error = [string]$_.Exception.Message }
  }
}
