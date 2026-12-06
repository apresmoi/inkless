<#
inkless Bluetooth helper for Windows.

Windows gives a paired serial (SPP) printer an outgoing COM port. This script
finds that port by the printer's address and pipes bytes between it and the
inkless CLI over stdio, with the same frames as the macOS and Linux helpers:
[type][uint32 big-endian length][payload].
  from CLI: W bytes to write, Q quit
  to CLI:   O opened {mtu,name,address,port}, A write done, D printer bytes, E error
With -List it prints the paired devices that have a port, as JSON, and exits.
#>
param([string]$Address, [switch]$List)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.IO.Ports;
using System.Text;
using System.Threading;

public static class InklessPipe {
  static readonly Stream Out = Console.OpenStandardOutput();
  static readonly object Gate = new object();
  static volatile bool closing;

  public static void Send(char kind, byte[] payload) {
    if (payload == null) payload = new byte[0];
    byte[] head = { (byte)kind, (byte)(payload.Length >> 24), (byte)(payload.Length >> 16), (byte)(payload.Length >> 8), (byte)payload.Length };
    lock (Gate) { Out.Write(head, 0, 5); Out.Write(payload, 0, payload.Length); Out.Flush(); }
  }
  public static void Send(char kind, string text) { Send(kind, Encoding.UTF8.GetBytes(text)); }

  static bool ReadFull(Stream s, byte[] buf) {
    int got = 0;
    while (got < buf.Length) { int n = s.Read(buf, got, buf.Length - got); if (n <= 0) return false; got += n; }
    return true;
  }

  public static int Run(string portName, string opened) {
    SerialPort port = new SerialPort(portName, 115200);
    try {
      port.WriteTimeout = 15000;
      port.Open();
    } catch (Exception e) { Send('E', "could not open " + portName + ": " + e.Message); return 1; }
    Send('O', opened);
    Thread reader = new Thread(() => {
      byte[] buf = new byte[4096];
      try {
        while (true) {
          int n = port.BaseStream.Read(buf, 0, buf.Length);
          if (n <= 0) break;
          byte[] data = new byte[n];
          Array.Copy(buf, data, n);
          Send('D', data);
        }
      } catch (Exception e) { if (!closing) Send('E', "the printer connection failed: " + e.Message); }
    });
    reader.IsBackground = true;
    reader.Start();
    Stream input = Console.OpenStandardInput();
    byte[] head = new byte[5];
    try {
      while (ReadFull(input, head)) {
        int length = (head[1] << 24) | (head[2] << 16) | (head[3] << 8) | head[4];
        byte[] payload = new byte[length];
        if (!ReadFull(input, payload) || head[0] == (byte)'Q') break;
        if (head[0] == (byte)'W') {
          port.BaseStream.Write(payload, 0, payload.Length);
          port.BaseStream.Flush();
          Send('A', (byte[])null);
        }
      }
    } catch (Exception e) { Send('E', "write failed: " + e.Message); closing = true; port.Close(); return 1; }
    closing = true;
    port.Close();
    return 0;
  }
}
'@

function Format-Address([string]$hex) { ($hex -split '(..)' -ne '') -join ':' }

# Paired devices with an outgoing serial port: Bluetooth names by address, then
# the SPP ports whose device id carries that address (incoming ports carry zeros).
function Get-Paired {
  $names = @{}
  foreach ($device in Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue) {
    if ($device.InstanceId -match '^BTHENUM\\DEV_([0-9A-F]{12})') { $names[$Matches[1]] = $device.FriendlyName }
  }
  foreach ($entry in Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%(COM%'") {
    if ($entry.PNPDeviceID -notmatch '^BTHENUM\\\{00001101-0000-1000-8000-00805F9B34FB\}.*&([0-9A-F]{12})_') { continue }
    $hex = $Matches[1]
    if ($hex -eq '000000000000' -or $entry.Name -notmatch '\((COM\d+)\)') { continue }
    [pscustomobject]@{ address = Format-Address $hex; name = [string]$names[$hex]; port = $Matches[1] }
  }
}

if ($List) {
  ConvertTo-Json -Compress -InputObject @(Get-Paired)
  exit 0
}
$want = ($Address -replace '[:-]', '').ToUpper()
$device = Get-Paired | Where-Object { ($_.address -replace ':', '') -eq $want } | Select-Object -First 1
if (-not $device) {
  [InklessPipe]::Send('E', "no paired device at $Address has a serial port; pair the printer in Windows Bluetooth settings")
  exit 1
}
$opened = ConvertTo-Json -Compress -InputObject @{ mtu = 512; name = $device.name; address = $device.address; port = $device.port }
exit [InklessPipe]::Run($device.port, $opened)
