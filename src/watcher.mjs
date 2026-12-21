export const watcherSource = String.raw`
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

class NsysPreview {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
  static readonly Condition buttons = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button);
  static readonly Condition labels = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text);
  static readonly StringComparison ci = StringComparison.OrdinalIgnoreCase;

  const string Preview = "Nsight Systems.nsys-timeline";

  static bool PreviewTabExists(IntPtr hwnd) {
    var window = AutomationElement.FromHandle(hwnd);
    var names = new OrCondition(
      new PropertyCondition(AutomationElement.NameProperty, Preview + " 关闭选项卡"),
      new PropertyCondition(AutomationElement.NameProperty, Preview + " Close tab"),
      new PropertyCondition(AutomationElement.NameProperty, Preview));
    return window.FindFirst(TreeScope.Descendants, names) != null;
  }

  static string CurrentReport(IntPtr hwnd) {
    int pid;
    GetWindowThreadProcessId(hwnd, out pid);
    using (Process p = Process.GetProcessById(pid)) {
      if (!p.ProcessName.Equals("Orca", ci)) return null;
    }
    // Most checks need only the current header, not a full UI tree walk.
    if (header != null) {
      try {
        string active = header.Current.Name;
        if (active != null && active.EndsWith(Preview, ci) && !header.Current.IsOffscreen)
          return Preview;
        if (active != null && active.Length > 3 && active[1] == ':' &&
            !active.EndsWith(".nsys-rep", ci) && !header.Current.IsOffscreen) return "";
      } catch (ElementNotAvailableException) { Track(null); }
    }
    AutomationElement window = AutomationElement.FromHandle(hwnd);
    if (window.Current.Name != "Orca") return null;
    CacheRequest cache = new CacheRequest();
    cache.AutomationElementMode = AutomationElementMode.Full;
    cache.Add(AutomationElement.NameProperty);
    string file = null;
    AutomationElement other = null;
    using (cache.Activate()) {
      foreach (AutomationElement item in window.FindAll(TreeScope.Descendants, buttons)) {
        string name = item.Cached.Name;
        if (name != null && name.EndsWith(Preview, ci) && name.Length > Preview.Length && name[1] == ':')
          { Track(item); return Preview; }
        if (name != null && name.Length > 3 && name[1] == ':' && Char.IsLetter(name[0]) &&
            (name[2] == '/' || name[2] == (char)92)) other = item;
        if (String.IsNullOrEmpty(name) || !name.EndsWith(".nsys-rep", ci) ||
            name.Length < 11 || name.IndexOfAny(new char[]{'\r','\n'}) >= 0) continue;
        bool remote = name[0]=='/' && name[1]!='/';
        if (!remote && (name[1] != ':' || !Char.IsLetter(name[0]))) continue;
        int pos = name.LastIndexOfAny(new char[] { '/', '\\' });
        if (!remote && (pos < 2 || (name[2] != '/' && name[2] != (char)92))) continue;
        if (file != null) return null;
        // Orca's header renders directory and filename as separate accessible text runs.
        Track(item);
        file = name.Substring(0, pos + 1) + name.Substring(pos + 1).TrimStart(' ');
      }
      if (file == null) { Track(other); return ""; }
      string leaf = Path.GetFileName(file);
      foreach (AutomationElement item in window.FindAll(TreeScope.Descendants, labels)) {
        string name = item.Cached.Name;
        if (String.IsNullOrEmpty(name) || !name.StartsWith(leaf, ci)) continue;
        if ((name.Contains("过大") || name.Contains("too large")) && name.Contains("Nsight Systems"))
          return file;
      }
    }
    return "";
  }

  // The editor header changes when Orca switches tabs. Watching the entire
  // renderer instead would dispatch thousands of events for large tables.
  static readonly AutoResetEvent changed = new AutoResetEvent(false);
  static readonly AutomationPropertyChangedEventHandler handler = (sender, e) => changed.Set();
  static AutomationElement header;
  static void Track(AutomationElement item) {
    if (header != null && item != null && Automation.Compare(header, item)) return;
    if (header != null) {
      try { Automation.RemoveAutomationPropertyChangedEventHandler(header, handler); } catch {}
    }
    header = item;
    if (header != null) {
      try {
        Automation.AddAutomationPropertyChangedEventHandler(header, TreeScope.Element,
          handler, AutomationElement.NameProperty, AutomationElement.HelpTextProperty);
      } catch { /* The timer also handles providers without events. */ }
    }
  }

  static void Watch() {
    string last = null;
    bool inPreview = false;
    IntPtr target = IntPtr.Zero;
    int empty = 0;
    while (true) {
      try {
        IntPtr hwnd = GetForegroundWindow();
        if (hwnd != target) { Track(null); target = hwnd; }
        if (hwnd == IntPtr.Zero) { Thread.Sleep(500); continue; }
        bool notified = changed.WaitOne(header == null ? (empty > 4 ? 1500 : 600) : 420);
        if (notified) Thread.Sleep(50);
        if (hwnd != GetForegroundWindow()) continue;
        string file = CurrentReport(hwnd);
        if (file == null || hwnd != GetForegroundWindow()) continue;
        empty = file.Length == 0 ? Math.Min(6, empty + 1) : 0;
        if (file == Preview) { inPreview = true; continue; }
        if (file.Length == 0) { last = null; inPreview = false; continue; }
        // Closing our preview can expose the previous oversized editor.
        // Ignore that transition until the user navigates elsewhere.
        if (inPreview) {
          inPreview = false;
          if (!PreviewTabExists(hwnd)) { last = file; continue; }
          last = null;
        }
        if (file.Equals(last, file.StartsWith("/") ? StringComparison.Ordinal : ci)) continue;
        Thread.Sleep(55);
        // Revalidate the exact header without another traversal of every control.
        if (hwnd != GetForegroundWindow() || header == null || header.Current.IsOffscreen) continue;
        string visibleName = header.Current.Name;
        int slash = Math.Max(visibleName.LastIndexOf('/'), visibleName.LastIndexOf((char)92));
        if (slash < 0 || !file.Equals(visibleName.Substring(0, slash + 1) +
            visibleName.Substring(slash + 1).TrimStart(' '), ci) || hwnd != GetForegroundWindow()) continue;
        Console.WriteLine(file);
        last = file;
      } catch (Exception) { target = IntPtr.Zero; Thread.Sleep(500); }
    }
  }

  static void Main() {
    Console.OutputEncoding = new UTF8Encoding(false);
    var reader = new Thread(Watch);
    reader.IsBackground = true;
    reader.Start();
    Console.WriteLine("ready");
    // The worker owns the input pipe. EOF also shuts down the watcher after a crash.
    Console.ReadLine();
  }
}
`
