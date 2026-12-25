"""PrintDrop Agent desktop window, tray icon, single instance and crash restart."""
import os, subprocess, sys, tempfile, threading, time, tkinter as tk
from pathlib import Path
from tkinter import messagebox, simpledialog, ttk
import agent

class App:
    def __init__(self, root):
        self.root, self.cfg = root, agent.load_config()
        agent.setup_logging(self.cfg)
        self.wake, self.reload = threading.Event(), True
        self.state = {"cloud": "Starting", "sync": "Never", "printer": "-", "current": ""}
        root.title("PrintDrop Agent")
        tk.Label(root, text="🖨 PrintDrop", font=("Segoe UI", 20, "bold"), fg="#1d4ed8").pack(pady=8)
        self.info = tk.Label(root, justify="left", font=("Segoe UI", 11))
        self.info.pack(padx=30, pady=8)
        bar = tk.Frame(root)
        bar.pack(pady=8)
        for text, fn in (("Connect Device", self.connect), ("Test Print", self.test),
                         ("Refresh Printer", self.wake.set), ("Settings", self.settings), ("View Logs", self.logs)):
            ttk.Button(bar, text=text, command=fn).pack(side="left", padx=3)
        threading.Thread(target=self.work, daemon=True).start()
        self.tray()
        self.draw()

    def work(self):
        proc = None
        while True:
            try:
                if self.reload:
                    self.reload, proc = False, None
                if proc is None:
                    cfg = dict(self.cfg)
                    if cfg["demo_mode"]:
                        cloud = agent.DemoCloud()
                        key, device, db = cloud.public_key, "DEMO", "demo.db"
                    else:
                        sec = agent.load_secret()
                        if not sec:
                            raise agent.JobError("Not paired. Click Connect Device.")
                        cloud = agent.Cloud(cfg["api_base_url"], sec["token"])
                        key, device, db = sec["public_key"], sec["device_id"], "jobs.db"
                    store = agent.DB(agent.HOME / db)
                    store.recover()
                    proc = self.proc = agent.Processor(cfg, store, cloud, key, device)
                proc.cycle()
                self.state.update(cloud="DEMO (not real)" if proc.cfg["demo_mode"] else "Connected",
                                  sync=time.strftime("%H:%M:%S"))
            except Exception as e:
                agent.log.warning("%s: %s", type(e).__name__, e)
                self.state["cloud"] = str(e)[:80] if isinstance(e, agent.JobError) else "Cannot reach server, retrying"
            self.wake.wait(max(5, int(self.cfg.get("poll_seconds", 10))))
            self.wake.clear()

    def draw(self):
        name = self.cfg["printer_name"]
        proc = getattr(self, "proc", None)
        c = proc.db.counts() if proc else {}
        status = agent.printer_status(name)[1] if name else "Choose one in Settings"
        self.info["text"] = "\n".join([
            f"Cloud: {self.state['cloud']}", f"Device ID: {proc.device if proc else '-'}",
            f"Printer: {name or '-'}", f"Printer status: {status}",
            f"Current job: {proc.current if proc and proc.current else 'None'}",
            f"Pending here: {c.get('RECEIVED', 0) + c.get('VALIDATED', 0) + c.get('PRINTING', 0)}",
            f"Sent to printer: {c.get('PRINT_SUBMITTED', 0)}",
            f"Failed: {c.get('FAILED', 0)}    Unknown (check paper): {c.get('UNKNOWN', 0)}",
            f"Last sync: {self.state['sync']}", f"Version: {agent.VERSION}"])
        self.root.after(3000, self.draw)

    def save(self):
        agent.save_config(self.cfg)
        self.reload = True
        self.wake.set()

    def connect(self):
        url = simpledialog.askstring("Connect", "Website address (https://...)", initialvalue=self.cfg["api_base_url"])
        code = url and simpledialog.askstring("Connect", "Pairing code from your PrintDrop website")
        if not code:
            return
        try:
            sec = agent.Cloud(url.strip()).register(code.strip())
            agent.save_secret(sec)
            self.cfg.update(api_base_url=url.strip(), device_id=sec["device_id"], demo_mode=False)
            self.save()
            messagebox.showinfo("PrintDrop", "Device connected.")
        except Exception as e:
            messagebox.showerror("PrintDrop", f"Could not connect: {e}")

    def settings(self):
        names, default = agent.list_printers()
        win = tk.Toplevel(self.root)
        win.title("Settings")
        tk.Label(win, text=f"Printer (Windows default: {default or 'none'})").pack(padx=20, pady=5)
        box = ttk.Combobox(win, values=names, state="readonly", width=45)
        box.set(self.cfg["printer_name"])
        box.pack(padx=20)
        demo = tk.BooleanVar(value=self.cfg["demo_mode"])
        ttk.Checkbutton(win, text="Demo mode (prints ONE free test job, no payment check)", variable=demo).pack(pady=8)
        def ok():
            self.cfg.update(printer_name=box.get(), demo_mode=demo.get())
            self.save()
            win.destroy()
        ttk.Button(win, text="Save", command=ok).pack(pady=8)

    def test(self):
        name = self.cfg["printer_name"]
        if not name:
            return messagebox.showwarning("PrintDrop", "Choose a printer in Settings first.")
        fd, path = tempfile.mkstemp(suffix=".pdf")
        os.write(fd, agent.demo_pdf())
        os.close(fd)
        s = {"pages": "", "copies": 1, "color": False, "duplex": False}
        result, error = agent.print_pdf(path, name, s)
        os.unlink(path)
        messagebox.showinfo("Test print", error or "Sent to the printer. Please check the paper.")

    def logs(self):
        os.startfile(self.cfg["log_dir"])

    def tray(self):
        try:
            import pystray
            from PIL import Image
            icon = pystray.Icon("PrintDrop", Image.new("RGB", (64, 64), "#1d4ed8"), "PrintDrop Agent", pystray.Menu(
                pystray.MenuItem("Open", lambda: self.root.after(0, self.root.deiconify), default=True),
                pystray.MenuItem("Exit", lambda: self.root.after(0, self.quit))))
            icon.run_detached()
            self.icon = icon
            self.root.protocol("WM_DELETE_WINDOW", self.root.withdraw)
            if "--background" in sys.argv:
                self.root.withdraw()
        except Exception as e:
            agent.log.warning("Tray unavailable: %s", e)
            self.root.protocol("WM_DELETE_WINDOW", self.root.iconify)

    def quit(self):
        if getattr(self, "proc", None) and self.proc.current:
            return messagebox.showwarning("PrintDrop", "A job is running. Try again in a moment.")
        self.icon.stop()
        self.root.destroy()

def main():
    if "--child" not in sys.argv:  # supervisor: one instance, restart after crashes
        import win32api, win32event
        mutex = win32event.CreateMutex(None, False, "PrintDropAgent")
        if win32api.GetLastError() == 183:
            return
        cmd = [sys.executable] + ([] if getattr(sys, "frozen", False) else [__file__]) + sys.argv[1:] + ["--child"]
        env = {**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"}
        while subprocess.call(cmd, env=env) != 0:
            time.sleep(10)
        return
    root = tk.Tk()
    App(root)
    root.mainloop()

if __name__ == "__main__":
    main()
