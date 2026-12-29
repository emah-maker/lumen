// A tiny WPF window for test/e2e/desktop-apps.js: a textbox, a button, a label, a checkbox and a password box. Built by the test with csc and run
// by PID; it is never activated (ShowActivated = false, no taskbar button) and sits off the user's screen area. WPF, because its controls
// report real UI Automation types and patterns (Edit, Button, CheckBox) and a PasswordBox reports IsPassword. With "popup" it also has what a
// CAD program has: a custom-drawn surface UI Automation cannot see into, and an open menu that is a window of its own (untitled, owned, reaching
// past the main window). It is a plain window, not a real Win32 menu: that would take the keyboard and mouse of whoever is using the computer.
// Modes for test/e2e/desktop-helper.js, driven only by window messages posted to this window: "late" shows that pop-up on a left click and
// closes it on a middle click; "closes" closes itself on the first key or button press, as a dialog does; "shadow" has a see-through pop-up
// with padding and a drop shadow, as a WPF drop-down list has (a click that reaches the window under the padding retitles it); "black" and
// "allblack" have a see-through pop-up whose content really is black. "menu" shows a real Win32 context menu from a child control of an owned
// palette, and "othermenu" one from a window that is not tied to this one: real menus take input, so only on the hidden desktop. "submenu" has
// a shadowed pop-up whose padding lies over a plain one (a submenu over its parent menu); "overlay" an orange window under a large see-through
// pop-up with a black square in it (a CAD program's overlay); "closechar" closes itself on the first character posted to it.
// For test/e2e/desktop-steps.js: "dialog" (Greet also opens a box of its own), "greet-closes" (Greet closes the window), "inside" (ticking
// "I agree" shows a dialog drawn inside the window), "hiddendesk-advance" (the name box hands the keyboard to the password box once 16
// characters are in it), "hiddendesk-password" / "hiddendesk-text" (see below); the title counts what reaches the password box. "swap" has a
// dialog inside the window that ticking "I agree" replaces with another; "big" adds as many items as the fourth argument says.
using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Peers;
using System.Windows.Controls;
using System.Windows.Interop;

class Surface : FrameworkElement { // no automation peer: only its pixels say what it is
  protected override void OnRender(System.Windows.Media.DrawingContext dc) { dc.DrawRectangle(System.Windows.Media.Brushes.SteelBlue, null, new Rect(0, 0, ActualWidth, ActualHeight)); }
}

// A dialog drawn inside the window (as a WinUI ContentDialog): no window of its own, but UI Automation says it is one.
class DialogBox : ContentControl { protected override AutomationPeer OnCreateAutomationPeer() { return new DialogPeer(this); } }
class DialogPeer : FrameworkElementAutomationPeer {
  public DialogPeer(FrameworkElement e) : base(e) { }
  protected override AutomationControlType GetAutomationControlTypeCore() { return AutomationControlType.Window; }
}

class TestApp {
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string name, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
  [DllImport("user32.dll")] static extern IntPtr CreatePopupMenu();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool AppendMenu(IntPtr menu, int flags, IntPtr id, string text);
  [DllImport("user32.dll")] static extern bool TrackPopupMenu(IntPtr menu, int flags, int x, int y, int reserved, IntPtr hwnd, IntPtr rect);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [STAThread] static void Main(string[] args) {
    string title = args.Length > 0 ? args[0] : "Lumen UIA Test";
    string[] xy = (args.Length > 1 ? args[1] : "-3000,100").Split(',');
    Application app = new Application();
    Window w = new Window { Title = title, Width = 380, Height = 340, ShowActivated = false, ShowInTaskbar = false, WindowStartupLocation = WindowStartupLocation.Manual, Left = double.Parse(xy[0]), Top = double.Parse(xy[1]), WindowStyle = WindowStyle.ToolWindow };
    StackPanel panel = new StackPanel { Margin = new Thickness(12) };
    TextBox name = new TextBox { Width = 220, HorizontalAlignment = HorizontalAlignment.Left };
    AutomationProperties.SetName(name, "Your name"); AutomationProperties.SetAutomationId(name, "txtName");
    Button go = new Button { Content = "Greet", Width = 100, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 8, 0, 0) };
    AutomationProperties.SetAutomationId(go, "btnGreet");
    TextBlock result = new TextBlock { Text = "Waiting", Margin = new Thickness(0, 8, 0, 0) };
    AutomationProperties.SetAutomationId(result, "lblResult");
    CheckBox agree = new CheckBox { Content = "I agree", Margin = new Thickness(0, 8, 0, 0) };
    AutomationProperties.SetAutomationId(agree, "chkAgree");
    PasswordBox pass = new PasswordBox { Password = "s3cret-value", Width = 220, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 8, 0, 0) };
    AutomationProperties.SetName(pass, "Secret"); AutomationProperties.SetAutomationId(pass, "txtSecret");
    TextBox pin = new TextBox { Text = "4111-plain-looking", Width = 220, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 8, 0, 0) }; // not a password box (IsPassword is false), but it calls itself a PIN
    AutomationProperties.SetName(pin, "Card PIN"); AutomationProperties.SetAutomationId(pin, "txtPin");
    pass.PasswordChanged += delegate { w.Title = title + " - secret now " + pass.Password.Length; }; // (the title says so when anything reaches the password box)
    go.Click += delegate { result.Text = "Hello, " + name.Text; w.Title = title + " - greeted " + name.Text; }; // (the title bar paints even where the window's client area does not, so a capture changes too)
    panel.Children.Add(name); panel.Children.Add(go); panel.Children.Add(result); panel.Children.Add(agree); panel.Children.Add(pass); panel.Children.Add(pin);
    if (args.Length > 2 && args[2] == "animate") { // (test/e2e/desktop-apps.js, the live picture: the window changes by itself, ten times a second, with no help from Lumen)
      TextBlock ticker = new TextBlock { Text = "Tick 0", FontSize = 28, Margin = new Thickness(0, 8, 0, 0) };
      AutomationProperties.SetAutomationId(ticker, "lblTick");
      panel.Children.Add(ticker);
      int n = 0;
      System.Windows.Threading.DispatcherTimer t = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(100) };
      t.Tick += delegate { n++; ticker.Text = "Tick " + n; ticker.Foreground = (n % 2 == 0) ? System.Windows.Media.Brushes.Black : System.Windows.Media.Brushes.Red; w.Title = title + " - tick " + n; }; // (the title bar is painted by Windows itself and shows in a capture even when the display is asleep or the window is parked off every screen; the client area then stops updating)
      t.Start();
    }
    string mode = args.Length > 2 ? args[2] : "";
    Window menu = null;
    Action open = delegate {
      Button item = new Button { Content = "Popup item", Background = System.Windows.Media.Brushes.Orange };
      menu = new Window { Title = "", Width = 180, Height = 90, ShowActivated = false, ShowInTaskbar = false, WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, WindowStartupLocation = WindowStartupLocation.Manual, Left = w.Left + 300, Top = w.Top + 60, Owner = w, Content = item };
      item.Click += delegate { w.Title = title + " - popup item chosen"; };
      menu.Show();
    };
    if (mode == "popup") {
      panel.Children.Insert(0, new Surface { Height = 30, Width = 220, HorizontalAlignment = HorizontalAlignment.Left });
      w.Loaded += delegate { open(); };
    }
    if (mode == "shadow") w.Loaded += delegate {
      Border box = new Border { Background = System.Windows.Media.Brushes.Orange, Margin = new Thickness(40), Effect = new System.Windows.Media.Effects.DropShadowEffect { BlurRadius = 16 } };
      new Window { Title = "", Width = 200, Height = 160, ShowActivated = false, ShowInTaskbar = false, WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, AllowsTransparency = true, Background = System.Windows.Media.Brushes.Transparent, WindowStartupLocation = WindowStartupLocation.Manual, Left = w.Left + 100, Top = w.Top + 80, Owner = w, Content = box }.Show();
    };
    if (mode == "black" || mode == "allblack") w.Loaded += delegate {
      TextBlock text = new TextBlock { Text = mode == "black" ? "Hi" : "", Foreground = System.Windows.Media.Brushes.White, Margin = new Thickness(4), HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top };
      new Window { Title = "", Width = 200, Height = 100, ShowActivated = false, ShowInTaskbar = false, WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, AllowsTransparency = true, Background = System.Windows.Media.Brushes.Black, WindowStartupLocation = WindowStartupLocation.Manual, Left = w.Left + 100, Top = w.Top + 80, Owner = w, Content = text }.Show();
    };
    if (mode == "menu" || mode == "othermenu") w.ContentRendered += delegate {
      Window palette = new Window { Title = "Palette", Width = 160, Height = 120, ShowActivated = false, ShowInTaskbar = false, WindowStyle = WindowStyle.ToolWindow, WindowStartupLocation = WindowStartupLocation.Manual, Left = w.Left + 420, Top = w.Top };
      if (mode == "menu") palette.Owner = w;
      palette.Show();
      IntPtr child = CreateWindowEx(0, "STATIC", "", 0x40000000 | 0x10000000, 0, 0, 40, 20, new WindowInteropHelper(palette).Handle, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
      IntPtr items = CreatePopupMenu();
      AppendMenu(items, 0, (IntPtr)1, "First choice");
      AppendMenu(items, 0, (IntPtr)2, "Second choice");
      RECT at; GetWindowRect(new WindowInteropHelper(w).Handle, out at);
      w.Dispatcher.BeginInvoke(new Action(delegate { TrackPopupMenu(items, 0, at.L + 60, at.T + 100, 0, child, IntPtr.Zero); }));
    };
    if (mode == "submenu") w.Loaded += delegate {
      Window parent = new Window { Title = "", Width = 200, Height = 160, ShowActivated = false, ShowInTaskbar = false, WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, Background = System.Windows.Media.Brushes.Orange, WindowStartupLocation = WindowStartupLocation.Manual, Left = w.Left + 100, Top = w.Top + 80, Owner = w };
      parent.SourceInitialized += delegate {
        HwndSource.FromHwnd(new WindowInteropHelper(parent).Handle).AddHook(delegate(IntPtr h, int msg, IntPtr wp, IntPtr lp, ref bool handled) {
          if (msg == 0x0201) w.Title = title + " - clicked parent";
          return IntPtr.Zero;
        });
      };
      parent.Show();
      Border box = new Border { Background = System.Windows.Media.Brushes.SteelBlue, Margin = new Thickness(40), Effect = new System.Windows.Media.Effects.DropShadowEffect { BlurRadius = 16 } };
      new Window { Title = "", Width = 200, Height = 160, ShowActivated = false, ShowInTaskbar = false, WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, AllowsTransparency = true, Background = System.Windows.Media.Brushes.Transparent, WindowStartupLocation = WindowStartupLocation.Manual, Left = w.Left + 260, Top = w.Top + 80, Owner = w, Content = box }.Show();
    };
    // (the hidden desktop composes nothing: only software rendering puts the window's own pixels where PrintWindow can take them)
    if (mode == "overlay") { System.Windows.Media.RenderOptions.ProcessRenderMode = RenderMode.SoftwareOnly; w.Background = System.Windows.Media.Brushes.Orange; }
    if (mode == "overlay") w.Loaded += delegate {
      Canvas over = new Canvas();
      System.Windows.Shapes.Rectangle square = new System.Windows.Shapes.Rectangle { Width = 60, Height = 60, Fill = System.Windows.Media.Brushes.Black };
      Canvas.SetLeft(square, 200); Canvas.SetTop(square, 200); over.Children.Add(square);
      new Window { Title = "", Width = 360, Height = 280, ShowActivated = false, ShowInTaskbar = false, WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, AllowsTransparency = true, Background = System.Windows.Media.Brushes.Transparent, WindowStartupLocation = WindowStartupLocation.Manual, Left = w.Left + 10, Top = w.Top + 40, Owner = w, Content = over }.Show();
    };
    if (mode == "shadow") w.SourceInitialized += delegate {
      HwndSource.FromHwnd(new WindowInteropHelper(w).Handle).AddHook(delegate(IntPtr h, int msg, IntPtr wp, IntPtr lp, ref bool handled) {
        if (msg == 0x0201) w.Title = title + " - clicked underneath";
        return IntPtr.Zero;
      });
    };
    // (keyboard messages of a window with the focus go through the thread filter, not the window's hook)
    if (mode == "closechar") ComponentDispatcher.ThreadFilterMessage += delegate(ref MSG m, ref bool handled) { if (m.message == 0x0102) { handled = true; w.Close(); } };
    if (mode == "late" || mode == "closes") w.SourceInitialized += delegate {
      HwndSource.FromHwnd(new WindowInteropHelper(w).Handle).AddHook(delegate(IntPtr h, int msg, IntPtr wp, IntPtr lp, ref bool handled) {
        if (mode == "closes" && (msg == 0x0100 || msg == 0x0201)) { handled = true; w.Close(); }
        if (mode == "late" && msg == 0x0201 && menu == null) open();
        if (mode == "late" && msg == 0x0207 && menu != null) { menu.Close(); menu = null; }
        return IntPtr.Zero;
      });
    };
    // Only for a run on a separate, never-shown desktop (test/helpers/hidden-desktop.js): the password box or the name box holds the keyboard
    // inside this program while it is not in front. On the user's own desktop SetFocus can bring this window forward, where it would catch
    // what they type.
    if (mode == "hiddendesk-password" || mode == "hiddendesk-text" || mode == "hiddendesk-advance") {
      w.Loaded += delegate { SetFocus(new WindowInteropHelper(w).Handle); if (mode == "hiddendesk-password") pass.Focus(); else name.Focus(); };
      if (mode == "hiddendesk-advance") name.TextChanged += delegate { if (name.Text.Length >= 16) pass.Focus(); };
      name.TextChanged += delegate { w.Title = title + " - name " + name.Text; };
    }
    if (mode == "dialog") { // (as a "Delete?" question would)
      go.Click += delegate { new Window { Title = "Are you sure?", Width = 220, Height = 100, ShowActivated = false, ShowInTaskbar = false, WindowStartupLocation = WindowStartupLocation.Manual, Left = w.Left + 40, Top = w.Top + 40, Owner = w }.Show(); };
    }
    if (mode == "inside") agree.Checked += delegate { panel.Children.Add(new DialogBox { Content = new Button { Content = "Delete it", IsDefault = true } }); };
    if (mode == "swap") { // (one dialog closes and another opens: as many as before)
      DialogBox first = new DialogBox { Content = new Button { Content = "Keep it" } };
      panel.Children.Add(first);
      agree.Checked += delegate { panel.Children.Remove(first); panel.Children.Add(new DialogBox { Content = new Button { Content = "Delete it", IsDefault = true } }); };
    }
    if (mode == "big") for (int i = 0; i < int.Parse(args[3]); i++) panel.Children.Add(new TextBlock { Text = "Row " + i }); // (test/e2e/desktop-steps.js: a program with very many items)
    if (mode == "greet-closes") go.Click += delegate { w.Close(); };
    w.Content = panel;
    app.Run(w);
  }
}
