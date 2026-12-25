# PrintDrop Windows Agent 1.0

## Get the installer (easiest, no coding)
1. Make a free account at github.com and create a new **private** repository.
2. Unzip this folder. On the repository page: "uploading an existing file", drag in everything inside the folder
   (including the `.github` folder), then Commit.
3. Open the **Actions** tab, wait for "Build installer" to show a green tick.
4. Open that run, download **PrintDrop-Setup** (under Artifacts), unzip it.
If it shows a red cross, copy the error text and send it to your developer or to Claude.

Or build on a Windows 10 PC: install Python 3.12 and Inno Setup 6, then double-click `build.bat`.

## Install at the shop
1. Install the HP LaserJet driver from HP, connect USB, print a Windows test page.
2. Run PrintDrop-Setup.exe. Windows may warn "unknown publisher" (the file is not code-signed):
   More info > Run anyway, only for a file you built yourself.
3. Settings > choose the HP printer > Save.
4. Test Print. 5. Connect Device (needs your website, below).
Keep the PC on, awake (Power settings > Sleep: Never) and signed in. Starts after sign-in.

## Printer test checklist (not yet done on real hardware)
- Test Print gives one A4 page.
- Demo mode in Settings prints one mock job; untick afterwards.
- Unplug USB / remove paper / open the door: note what "Printer status" shows.
- With your website: check copies, page ranges, duplex, and restart the PC mid-queue.

## Troubleshooting
- "Not paired": click Connect Device.
- "Cannot reach server": check internet and website address; see View Logs.
- "Offline / Not found": check cable, power, driver, then Refresh Printer.
- UNKNOWN job: look at the printer tray. The agent will never reprint it by itself.
- "Sent to printer" means Windows accepted it, not proof that paper came out.
- After replacing the PC or Windows user, pair again.

## Backend contract (give this to your website developer)
HTTPS JSON. All calls except register send `Authorization: Bearer <token>`. Success = 200.

| Call | Request | Response |
|---|---|---|
| POST /api/agent/register | {"pairing_code": str} (single use, short lived) | {"device_id","token","public_key"} |
| POST /api/agent/heartbeat | {"version","printer","printer_status","ready"} | {} |
| GET /api/agent/jobs | | {"jobs":[{"payload": b64, "signature": b64}]} |
| GET /api/agent/jobs/{id}/download | | PDF bytes (no redirect) |
| POST /api/agent/jobs/{id}/acknowledge | {} | {} |
| POST /api/agent/jobs/{id}/status | {"status": "PRINT_SUBMITTED" or "FAILED" or "UNKNOWN", "error": str} | {} |

`public_key`: base64 of the raw 32-byte Ed25519 public key. `signature`: Ed25519 over the decoded payload bytes.
Payload JSON: {"job_id","device_id","expires" (unix seconds),"sha256" (hex of PDF),"copies" 1-50,
"color" bool,"duplex" bool,"paper":"A4","pages": "" or "1-3,5"}

Server rules: sign only after verifying payment with the payment provider; keep the private key on the server;
endpoints must accept repeats (idempotent); stop listing a job once acknowledged, but if no status arrives,
flag it for a human instead of creating a new job.

## Files
agent.py (database, security, printer, PDF, cloud, jobs), app.py (window, tray), tests/, build.bat,
installer.iss, .github/workflows/build.yml. Tests: `py -3.12 -m pytest -q`
SumatraPDF is GPL software; include its licence notice if you distribute the installer.
