// The window test/e2e/desktop-direct.js drives: each thing done to it is written to a log file, one line each, so the test can count that
// every click, tick, pick and expand arrived exactly once, and see whether the window was activated or given the keyboard focus.
// Arguments: title, "left,top", log file, mode. "plain" has no text field; "fields" also has a text box saved when the focus leaves it
// (the WPF default binding) and a password box. "Stall" holds the program's UI thread for 6 s (a click still running; a hung program).
using System;
using System.ComponentModel;
using System.IO;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Data;

public class Model {
  public static Action<string> Log;
  string name = "old";
  public string Name { get { return name; } set { name = value; Log("saved " + value); } }
}

public static class DirectApp {
  [STAThread] static void Main(string[] args) {
    string[] xy = args[1].Split(',');
    Action<string> log = delegate(string s) { File.AppendAllText(args[2], s + "\n"); };
    Model.Log = log;
    Model model = new Model();
    Window w = new Window { Title = args[0], Width = 340, Height = 420, ShowActivated = false, ShowInTaskbar = false, WindowStartupLocation = WindowStartupLocation.Manual, Left = double.Parse(xy[0]), Top = double.Parse(xy[1]), WindowStyle = WindowStyle.ToolWindow };
    StackPanel panel = new StackPanel { Margin = new Thickness(10) };
    Button press = new Button { Content = "Press" };
    press.Click += delegate { log("pressed, model " + model.Name); };
    panel.Children.Add(press);
    CheckBox agree = new CheckBox { Content = "Agree" };
    agree.Checked += delegate { log("ticked"); };
    agree.Unchecked += delegate { log("unticked"); };
    panel.Children.Add(agree);
    ListBox list = new ListBox();
    list.Items.Add(new ListBoxItem { Content = "Alpha" });
    list.Items.Add(new ListBoxItem { Content = "Beta" });
    list.SelectionChanged += delegate { log("picked"); };
    panel.Children.Add(list);
    Expander more = new Expander { Header = "More", Content = new TextBlock { Text = "inside" } };
    AutomationProperties.SetName(more, "More");
    more.Expanded += delegate { log("expanded"); };
    panel.Children.Add(more);
    Button remake = new Button { Content = "Remake" };
    remake.Click += delegate {
      panel.Children.Remove(press);
      Button other = new Button { Content = "Press" };
      other.Click += delegate { log("pressed the new one"); };
      panel.Children.Insert(0, other);
    };
    panel.Children.Add(remake);
    Button stall = new Button { Content = "Stall" };
    stall.Click += delegate { log("stalling"); Thread.Sleep(6000); log("awake"); };
    panel.Children.Add(stall);
    if (args[3] == "fields") {
      TextBox box = new TextBox();
      AutomationProperties.SetName(box, "Note");
      box.SetBinding(TextBox.TextProperty, new Binding("Name") { Source = model, Mode = BindingMode.TwoWay });
      panel.Children.Add(box);
      PasswordBox secret = new PasswordBox();
      AutomationProperties.SetName(secret, "Secret");
      secret.PasswordChanged += delegate { log("password changed"); };
      panel.Children.Add(secret);
    }
    w.Activated += delegate { log("activated"); };
    w.GotKeyboardFocus += delegate { log("focus"); };
    w.Content = panel;
    new Application().Run(w);
  }
}
