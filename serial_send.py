#!/usr/bin/env python3
"""Write a TSPL job to the Mac SPP device /dev/cu.PM290 (binary-safe)."""
import os
import sys
import time

import serial

PORT = os.environ.get("PM290_SERIAL", "/dev/cu.PM290")


def main() -> None:
    data = sys.stdin.buffer.read()
    if not data:
        sys.stderr.write("serial_send: empty stdin\n")
        sys.exit(1)
    ser = serial.Serial(
        PORT,
        baudrate=115200,
        timeout=1.0,
        write_timeout=8,
        xonxoff=True,
        rtscts=False,
        dsrdtr=False,
    )
    ser.dtr = True
    ser.rts = True
    ser.reset_input_buffer()
    ser.reset_output_buffer()
    ser.write(b"\x11")  # XON
    ser.write(b"\x1b!o\r\n")
    ser.flush()
    time.sleep(0.2)
    pre = ser.read(256)
    if pre:
        sys.stderr.write(f"serial_send pre {pre!r}\n")
    ser.write(b"CONFIG?\r\n")
    ser.flush()
    time.sleep(0.6)
    cfg = ser.read(256)
    if b"CONFIG" not in cfg:
        sys.stderr.write(f"serial_send: no CONFIG reply ({cfg!r}) — SPP is down\n")
        ser.close()
        sys.exit(2)
    off = 0
    chunk = 128
    while off < len(data):
        n = ser.write(data[off : off + chunk])
        ser.flush()
        off += n
        time.sleep(0.008)
    t = max(3.0, len(data) / 4000)
    deadline = time.time() + t
    buf = b""
    while time.time() < deadline:
        buf += ser.read(256)
        time.sleep(0.05)
    if buf:
        sys.stderr.write(f"serial_send rx {buf[:200]!r}\n")
    ser.close()
    sys.stderr.write(f"serial_send wrote {len(data)}b to {PORT}\n")


if __name__ == "__main__":
    main()
