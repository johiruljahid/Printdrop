"""PrintDrop core: config, database, security, printer, PDF, cloud, job processing."""
import base64, hashlib, io, json, logging, os, re, sqlite3, subprocess, sys, time, uuid
from contextlib import closing
from logging.handlers import RotatingFileHandler
from pathlib import Path
import requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

VERSION = "1.0.0"
HOME = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "PrintDrop"
DEFAULTS = {"api_base_url": "", "poll_seconds": 10, "device_id": "", "printer_name": "",
            "max_file_mb": 25, "temp_dir": str(HOME / "temp"), "log_dir": str(HOME / "logs"),
            "demo_mode": False}
log = logging.getLogger("printdrop")

class JobError(Exception):
    pass

def load_config():
    try:
        return {**DEFAULTS, **json.loads((HOME / "config.json").read_text("utf-8-sig"))}
    except FileNotFoundError:
        return dict(DEFAULTS)

def save_config(cfg):
    HOME.mkdir(parents=True, exist_ok=True)
    (HOME / "config.json").write_text(json.dumps(cfg, indent=2), "utf-8")

def setup_logging(cfg):
    Path(cfg["log_dir"]).mkdir(parents=True, exist_ok=True)
    h = RotatingFileHandler(Path(cfg["log_dir"]) / "agent.log", maxBytes=1_000_000, backupCount=3, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(h)
    log.setLevel(logging.INFO)

# ---- secrets (Windows DPAPI, tied to this Windows user) ----
def save_secret(data: dict):
    import win32crypt
    HOME.mkdir(parents=True, exist_ok=True)
    (HOME / "secret.bin").write_bytes(win32crypt.CryptProtectData(json.dumps(data).encode(), "PrintDrop", None, None, None, 0))

def load_secret():
    f = HOME / "secret.bin"
    if not f.exists():
        return None
    import win32crypt
    return json.loads(win32crypt.CryptUnprotectData(f.read_bytes(), None, None, None, 0)[1])

# ---- database ----
class DB:
    def __init__(self, path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.path = str(path)
        self.run("CREATE TABLE IF NOT EXISTS jobs(job_id TEXT PRIMARY KEY, device_id TEXT, status TEXT NOT NULL,"
                 "printer TEXT, copies INTEGER, pages TEXT, created REAL, submitted REAL, error TEXT, reported INTEGER DEFAULT 0)")

    def run(self, sql, args=()):
        with closing(sqlite3.connect(self.path, timeout=10)) as c, c:
            return c.execute(sql, args).fetchall()

    def claim(self, s, device, printer):
        """True only the first time a job id is seen."""
        try:
            self.run("INSERT INTO jobs(job_id,device_id,status,printer,copies,pages,created) VALUES(?,?,'RECEIVED',?,?,?,?)",
                     (s["job_id"], device, printer, s["copies"], s["pages"], time.time()))
            return True
        except sqlite3.IntegrityError:
            return False

    def set(self, job_id, status, error=""):
        self.run("UPDATE jobs SET status=?, error=?, reported=0, submitted=CASE WHEN ?='PRINT_SUBMITTED' THEN ? ELSE submitted END WHERE job_id=?",
                 (status, error[:300], status, time.time(), job_id))

    def recover(self):
        """After a crash. PRINTING may already be on paper, so it is never retried."""
        self.run("UPDATE jobs SET status='UNKNOWN', error='Stopped while printing. Check the paper.', reported=0 WHERE status='PRINTING'")
        self.run("DELETE FROM jobs WHERE status IN ('RECEIVED','VALIDATED')")  # nothing was printed

    def counts(self):
        return dict(self.run("SELECT status, COUNT(*) FROM jobs GROUP BY status"))

# ---- validation ----
def verify_job(job, public_key_b64, device_id):
    """Only the signed payload is trusted."""
    try:
        raw = base64.b64decode(job["payload"], validate=True)
        key = Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key_b64))
        key.verify(base64.b64decode(job["signature"], validate=True), raw)
        s = json.loads(raw)
        assert s["device_id"] == device_id, "wrong device"
        assert time.time() < float(s["expires"]), "expired"
        assert re.fullmatch(r"[A-Za-z0-9_-]{1,64}", s["job_id"]), "bad job id"
        assert re.fullmatch(r"[a-f0-9]{64}", s["sha256"]), "bad hash"
        assert type(s["copies"]) is int and 1 <= s["copies"] <= 50, "bad copies"
        assert type(s["color"]) is bool and type(s["duplex"]) is bool, "bad options"
        assert s["paper"] == "A4", "only A4 is supported"
        assert re.fullmatch(r"(\d{1,4}(-\d{1,4})?(,\d{1,4}(-\d{1,4})?)*)?", s["pages"]), "bad pages"
        for part in filter(None, s["pages"].split(",")):
            a, _, b = part.partition("-")
            assert 1 <= int(a) <= int(b or a), "bad page range"
        return s
    except Exception as e:
        raise JobError(f"Unauthorized or invalid job ({type(e).__name__}: {e})")

def check_pdf(data: bytes, sha256, max_bytes):
    if len(data) > max_bytes:
        raise JobError("File too large")
    if not data.startswith(b"%PDF-") or b"%%EOF" not in data[-2048:]:
        raise JobError("Not a valid PDF")
    if hashlib.sha256(data).hexdigest() != sha256:
        raise JobError("File does not match the authorized document")

# ---- printer ----
BAD = {0x2: "Printer error", 0x1: "Paused", 0x8: "Paper jam", 0x10: "Out of paper", 0x80: "Offline",
       0x1000: "Not available", 0x40000: "Out of toner", 0x100000: "Needs attention", 0x400000: "Door open"}

def list_printers():
    import win32print
    names = [p[2] for p in win32print.EnumPrinters(2 | 4)]
    try:
        default = win32print.GetDefaultPrinter()
    except Exception:
        default = ""
    return names, default

def printer_status(name):
    """(ready, text). Drivers do not always report every fault."""
    try:
        import win32print
        h = win32print.OpenPrinter(name)
        try:
            info = win32print.GetPrinter(h, 2)
        finally:
            win32print.ClosePrinter(h)
    except Exception:
        return False, "Not found"
    problems = [t for bit, t in BAD.items() if info["Status"] & bit]
    if info["Attributes"] & 0x400:
        problems.append("Offline")
    return (not problems), ", ".join(problems) or "Ready"

def check_capabilities(name, s):
    import win32print
    h = win32print.OpenPrinter(name)
    try:
        port = win32print.GetPrinter(h, 2)["pPortName"]
    finally:
        win32print.ClosePrinter(h)
    for wanted, cap, label in ((s["duplex"], 7, "Duplex"), (s["color"], 32, "Color")):
        if wanted and win32print.DeviceCapabilities(name, port, cap) != 1:
            raise JobError(f"{label} is not supported by this printer")

# ---- PDF engine ----
def sumatra():
    base = Path(sys.executable).parent if getattr(sys, "frozen", False) else Path(__file__).parent
    return base / "vendor" / "SumatraPDF.exe"

def print_pdf(path, printer, s, run=subprocess.run):
    """Returns (status, error). Never claims the paper physically printed."""
    opts = [s["pages"]] if s["pages"] else []
    opts += [f"{s['copies']}x", "color" if s["color"] else "monochrome",
             "duplexlong" if s["duplex"] else "simplex", "paper=A4", "fit"]
    cmd = [str(sumatra()), "-print-to", printer, "-print-settings", ",".join(opts), "-silent", str(path)]
    try:
        code = run(cmd, timeout=300, shell=False).returncode
    except FileNotFoundError:
        return "FAILED", "PDF engine is missing. Reinstall the agent."
    except (subprocess.TimeoutExpired, OSError) as e:
        return "UNKNOWN", f"Print command did not finish ({type(e).__name__}). Check the paper."
    if code != 0:
        return "UNKNOWN", f"Print command exit code {code}. Check the paper."
    return "PRINT_SUBMITTED", ""

# ---- cloud ----
class Cloud:
    def __init__(self, base, token="", session=None):
        if not base.lower().startswith("https://"):
            raise JobError("Server address must start with https://")
        self.base, self.http = base.rstrip("/"), session or requests.Session()
        if token:
            self.http.headers["Authorization"] = f"Bearer {token}"

    def call(self, method, path, **kw):
        r = self.http.request(method, self.base + path, timeout=30, allow_redirects=False, **kw)
        if r.status_code != 200:
            raise requests.HTTPError(f"Server returned {r.status_code} for {path}")
        return r

    def register(self, code):
        d = self.call("POST", "/api/agent/register", json={"pairing_code": code}).json()
        return {k: str(d[k]) for k in ("device_id", "token", "public_key")}

    def heartbeat(self, info):
        self.call("POST", "/api/agent/heartbeat", json=info)

    def jobs(self):
        return self.call("GET", "/api/agent/jobs").json()["jobs"]

    def download(self, job_id, limit):
        buf = io.BytesIO()
        with self.call("GET", f"/api/agent/jobs/{job_id}/download", stream=True) as r:
            for chunk in r.iter_content(65536):
                buf.write(chunk)
                if buf.tell() > limit:
                    raise JobError("File too large")
        return buf.getvalue()

    def ack(self, job_id):
        self.call("POST", f"/api/agent/jobs/{job_id}/acknowledge", json={})

    def status(self, job_id, status, error):
        self.call("POST", f"/api/agent/jobs/{job_id}/status", json={"status": status, "error": error})

def demo_pdf():
    stream = b"BT /F1 24 Tf 60 750 Td (PrintDrop DEMO / TEST - not a paid order) Tj ET"
    objs = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
            b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
            b"<</Length %d>>stream\n%s\nendstream" % (len(stream), stream),
            b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    out, offs = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (i, o)
    x = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % o for o in offs)
    return out + b"trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n" % x

class DemoCloud:
    """Fake local server: one mock job. No payment, no network."""
    def __init__(self):
        self.key, self.sent = Ed25519PrivateKey.generate(), False
        self.public_key = base64.b64encode(self.key.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw)).decode()

    def sign(self, **change):
        s = {"job_id": f"demo-{uuid.uuid4().hex}", "device_id": "DEMO", "expires": time.time() + 300,
             "sha256": hashlib.sha256(demo_pdf()).hexdigest(), "copies": 1, "color": False,
             "duplex": False, "paper": "A4", "pages": "", **change}
        raw = json.dumps(s).encode()
        return {"payload": base64.b64encode(raw).decode(), "signature": base64.b64encode(self.key.sign(raw)).decode()}

    def jobs(self):
        first, self.sent = not self.sent, True
        return [self.sign()] if first else []

    def download(self, *_): return demo_pdf()
    def heartbeat(self, *_): pass
    def ack(self, *_): pass
    def status(self, *_): pass

# ---- processor ----
class Processor:
    def __init__(self, cfg, db, cloud, public_key, device_id, status=printer_status,
                 caps=check_capabilities, printer=print_pdf):
        self.cfg, self.db, self.cloud, self.key, self.device = cfg, db, cloud, public_key, device_id
        self.status, self.caps, self.print = status, caps, printer
        self.current = ""

    def report(self):
        for job_id, status, error in self.db.run("SELECT job_id,status,error FROM jobs WHERE reported=0 AND status IN ('PRINT_SUBMITTED','FAILED','UNKNOWN')"):
            self.cloud.status(job_id, status, error or "")  # resends the report only, never the print
            self.db.run("UPDATE jobs SET reported=1 WHERE job_id=?", (job_id,))

    def cycle(self):
        name = self.cfg["printer_name"]
        ready, text = self.status(name) if name else (False, "No printer selected")
        self.cloud.heartbeat({"version": VERSION, "printer": name, "printer_status": text, "ready": ready})
        self.report()
        if ready:  # otherwise jobs wait safely in the cloud
            for job in self.cloud.jobs():
                try:
                    self.handle(job, name)
                except JobError as e:
                    log.warning("Job rejected: %s", e)
                if not self.status(name)[0]:
                    break
            self.report()

    def handle(self, job, name):
        s = verify_job(job, self.key, self.device)
        jid = s["job_id"]
        if not self.db.claim(s, self.device, name):
            return log.info("Duplicate job ignored: %s", jid)
        path = Path(self.cfg["temp_dir"]) / f"{jid}.pdf"
        self.current = jid
        try:
            limit = int(self.cfg["max_file_mb"]) * 1024 * 1024
            data = self.cloud.download(jid, limit)
            check_pdf(data, s["sha256"], limit)
            self.caps(name, s)
            self.db.set(jid, "VALIDATED")
            self.cloud.ack(jid)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            self.db.set(jid, "PRINTING")  # written BEFORE printing
            result, error = self.print(path, name, s)
            self.db.set(jid, result, error)
            log.info("Job %s: %s %s", jid, result, error)
        except JobError as e:
            self.db.set(jid, "FAILED", str(e))
        except Exception:
            # before printing started it is safe to retry later
            self.db.run("DELETE FROM jobs WHERE job_id=? AND status IN ('RECEIVED','VALIDATED')", (jid,))
            self.db.run("UPDATE jobs SET status='UNKNOWN', reported=0 WHERE job_id=? AND status='PRINTING'", (jid,))
            raise
        finally:
            self.current = ""
            path.unlink(missing_ok=True)
