const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// Sends raw bytes (ESC/POS) straight to a Windows print queue through the spooler as a RAW job,
// so the printer driver never tries to render a page. Uses PowerShell + winspool.drv, which
// avoids shipping a native Node module. The printer name and file path are passed through
// environment variables, never spliced into the command text.
const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PosRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
  }
  [DllImport("winspool.drv", CharSet = CharSet.Ansi, SetLastError = true)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Ansi, SetLastError = true)] public static extern bool StartDocPrinter(IntPtr h, int l, [In] DOCINFO d);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int c, out int w);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("OpenPrinter failed: " + Marshal.GetLastWin32Error());
    try {
      DOCINFO di = new DOCINFO(); di.pDocName = "POS Receipt"; di.pDataType = "RAW";
      if (!StartDocPrinter(h, 1, di)) throw new Exception("StartDocPrinter failed: " + Marshal.GetLastWin32Error());
      try {
        StartPagePrinter(h);
        int written;
        bool ok = WritePrinter(h, data, data.Length, out written);
        EndPagePrinter(h);
        if (!ok || written != data.Length) throw new Exception("WritePrinter failed: " + Marshal.GetLastWin32Error());
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
'@
# Stays running: one job per input line (JSON with the printer name and the bytes as base64),
# one answer line per job ("OK id" or "ERR id message"). The C# above is compiled only once.
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $id = "0"
  try {
    $job = $line | ConvertFrom-Json
    $id = [string]$job.id
    [PosRawPrint]::Send([string]$job.printer, [Convert]::FromBase64String([string]$job.data))
    [Console]::Out.WriteLine("OK " + $id)
  } catch {
    $msg = ($_.Exception.Message -replace "[\r\n]+", " ")
    [Console]::Out.WriteLine("ERR " + $id + " " + $msg)
  }
  [Console]::Out.Flush()
}
`;

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 20000;

// One job at a time, so two quick prints can never interleave on the printer.
let queue = Promise.resolve();

// The PowerShell helper starts once (see warmUp) and then takes every job over its input, so a
// receipt no longer waits for PowerShell to start and compile each time.
let helper = null; // { child, scriptFile, ready: Promise, pending: Map }
let nextJobId = 1;

function startHelper() {
  const scriptFile = path.join(os.tmpdir(), `pos-rawprint-${crypto.randomBytes(8).toString('hex')}.ps1`);
  fs.writeFileSync(scriptFile, PS_SCRIPT, 'utf8');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile],
    { windowsHide: true }
  );
  const state = { child, scriptFile, pending: new Map(), buffer: '', ready: null, markReady: null, dead: false };
  state.ready = new Promise((resolve) => {
    state.markReady = resolve;
  });

  const finish = (error) => {
    if (state.dead) return;
    state.dead = true;
    if (helper === state) helper = null;
    try {
      fs.unlinkSync(scriptFile);
    } catch {
      /* already gone */
    }
    for (const job of state.pending.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    state.pending.clear();
    state.markReady();
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    state.buffer += chunk;
    let nl;
    while ((nl = state.buffer.indexOf('\n')) >= 0) {
      const line = state.buffer.slice(0, nl).replace(/\r$/, '');
      state.buffer = state.buffer.slice(nl + 1);
      if (line === 'READY') {
        state.markReady();
        continue;
      }
      const m = /^(OK|ERR) (\S+)(?: (.*))?$/.exec(line);
      if (!m) continue;
      const job = state.pending.get(m[2]);
      if (!job) continue;
      state.pending.delete(m[2]);
      clearTimeout(job.timer);
      if (m[1] === 'OK') job.resolve();
      else job.reject(new Error(m[3] || 'Print failed'));
    }
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  child.on('error', (err) => finish(new Error(`Could not start PowerShell: ${err.message}`)));
  child.on('close', (code) => finish(new Error(stderr.trim() || `Print helper stopped (exit code ${code})`)));
  return state;
}

function getHelper() {
  if (!helper) helper = startHelper();
  return helper;
}

/** Starts the print helper ahead of the first receipt. Safe to call more than once. */
function warmUp() {
  try {
    getHelper();
  } catch {
    /* printing will try again when a receipt is sent */
  }
}

/** Stops the helper (when the app closes). */
function shutdown() {
  if (helper) {
    try {
      helper.child.kill();
    } catch {
      /* already gone */
    }
  }
}

async function runRawPrint(printerName, data) {
  const state = getHelper();
  await state.ready;
  if (state.dead) throw new Error('Could not start the print helper');
  const id = String(nextJobId++);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      reject(new Error('Printing timed out'));
      // A stuck helper is replaced by a fresh one for the next receipt. It is let go right now,
      // not when its process finally closes, or a receipt sent straight away would be written to it.
      if (helper === state) helper = null;
      try {
        state.child.kill();
      } catch {
        /* already gone */
      }
    }, TIMEOUT_MS);
    state.pending.set(id, { resolve, reject, timer });
    const line = JSON.stringify({ id, printer: printerName, data: data.toString('base64') }) + '\n';
    state.child.stdin.write(line, (err) => {
      if (err) {
        clearTimeout(timer);
        state.pending.delete(id);
        reject(new Error(`Could not reach the print helper: ${err.message}`));
      }
    });
  });
}

/**
 * Prints raw bytes to an installed printer. The caller must pass a name that is in the
 * installed-printers list; the data is capped in size.
 */
function printRaw(printerName, data) {
  if (typeof printerName !== 'string' || !printerName) {
    return Promise.reject(new Error('No printer selected'));
  }
  const buf = Buffer.from(data);
  if (buf.length === 0 || buf.length > MAX_BYTES) {
    return Promise.reject(new Error('Invalid receipt data'));
  }
  const job = queue.then(() => runRawPrint(printerName, buf));
  queue = job.catch(() => {});
  return job;
}

module.exports = { printRaw, warmUp, shutdown };
