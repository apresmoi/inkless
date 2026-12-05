#!/usr/bin/env python3
"""inkless Bluetooth helper for Linux.

Opens an RFCOMM channel with Python's standard socket module (BlueZ) and pipes
bytes between it and the inkless CLI over stdio, using the same frames as the
macOS helper: [type][uint32 big-endian length][payload].
  from CLI: W bytes to write, Q quit
  to CLI:   O opened {mtu,name,address}, A write done, D printer bytes, E error
"""
import argparse
import json
import os
import select
import socket
import struct
import sys

MTU = 512


def send(kind, payload=b""):
    if isinstance(payload, str):
        payload = payload.encode()
    os.write(1, kind.encode() + struct.pack(">I", len(payload)) + payload)


def fail(message):
    send("E", message)
    sys.exit(1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--address", required=True)
    parser.add_argument("--channel", type=int, default=1)
    args = parser.parse_args()
    if not hasattr(socket, "AF_BLUETOOTH"):
        fail("this Python has no Bluetooth socket support (BlueZ headers missing)")
    try:
        sock = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM)
        sock.settimeout(15)
        sock.connect((args.address, args.channel))
        sock.settimeout(None)
    except OSError as error:
        fail(f"could not open RFCOMM channel {args.channel} on {args.address}: {error}")
    send("O", json.dumps({"mtu": MTU, "name": "", "address": args.address}))

    pending = b""
    stdin = sys.stdin.fileno()
    while True:
        ready, _, _ = select.select([sock, stdin], [], [])
        if sock in ready:
            try:
                data = sock.recv(4096)
            except OSError as error:
                fail(f"the printer connection failed: {error}")
            if not data:
                fail("the printer closed the connection")
            send("D", data)
        if stdin in ready:
            chunk = os.read(stdin, 65536)
            if not chunk:
                break
            pending += chunk
            while len(pending) >= 5:
                kind = pending[:1].decode()
                (length,) = struct.unpack(">I", pending[1:5])
                if len(pending) < 5 + length:
                    break
                payload, pending = pending[5:5 + length], pending[5 + length:]
                if kind == "Q":
                    sock.close()
                    return
                if kind == "W":
                    try:
                        sock.sendall(payload)
                    except OSError as error:
                        fail(f"write failed: {error}")
                    send("A")
    sock.close()


if __name__ == "__main__":
    main()
