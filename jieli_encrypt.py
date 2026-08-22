#!/usr/bin/env python3
"""Jieli RcspAuth.getEncryptedAuthData via Unicorn emulation of libjl_ota_auth.so."""
import os
import struct
import sys

from unicorn import Uc, UcError, UC_ARCH_ARM64, UC_MODE_ARM, UC_HOOK_CODE
from unicorn.arm64_const import (
    UC_ARM64_REG_SP, UC_ARM64_REG_X0, UC_ARM64_REG_X1, UC_ARM64_REG_X2,
    UC_ARM64_REG_X3, UC_ARM64_REG_LR, UC_ARM64_REG_PC, UC_ARM64_REG_TPIDR_EL0,
)

SO_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "libjl_ota_auth.so")


def encrypt16(payload: bytes) -> bytes:
    if len(payload) != 16:
        raise ValueError("payload must be 16 bytes")
    so = open(SO_PATH, "rb").read()
    mu = Uc(UC_ARCH_ARM64, UC_MODE_ARM)
    mu.mem_map(0x0, 0x4000)
    mu.mem_write(0x0, so[:0x4000])
    mu.mem_map(0xB000, 0x2000)
    mu.mem_write(0xB0E8, so[0x30E8:0x30E8 + 0x7E])
    mu.mem_map(0x80000, 0x10000)
    mu.reg_write(UC_ARM64_REG_SP, 0x88000)
    mu.mem_map(0x90000, 0x10000)
    heap = {"p": 0x90000}

    def on_code(uc, addr, size, _):
        if addr == 0x2DC0:
            n = uc.reg_read(UC_ARM64_REG_X0)
            p = heap["p"]
            heap["p"] += (n + 16) & ~15
            uc.reg_write(UC_ARM64_REG_X0, p)
            uc.reg_write(UC_ARM64_REG_PC, uc.reg_read(UC_ARM64_REG_LR))
        elif addr == 0x2DD0:
            uc.reg_write(UC_ARM64_REG_PC, uc.reg_read(UC_ARM64_REG_LR))
        elif addr == 0x2DE0:
            uc.emu_stop()

    mu.hook_add(UC_HOOK_CODE, on_code, begin=0x2DC0, end=0x2DE4)
    mu.mem_map(0xA0000, 0x1000)
    mu.mem_write(0xA0000 + 0x28, struct.pack("<Q", 0x1122334455667788))
    mu.reg_write(UC_ARM64_REG_TPIDR_EL0, 0xA0000)
    mu.mem_map(0xC0000, 0x1000)
    mu.mem_write(0xC0000, payload)
    mu.mem_write(0xC0040, b"\x00" * 16)
    mu.reg_write(UC_ARM64_REG_X0, 0xB160)
    mu.reg_write(UC_ARM64_REG_X1, 0xC0000)
    mu.reg_write(UC_ARM64_REG_X2, 0xB150)
    mu.reg_write(UC_ARM64_REG_X3, 0xC0040)
    mu.reg_write(UC_ARM64_REG_LR, 0xDEAD)
    mu.emu_start(0x146C, 0xDEAD, timeout=2_000_000)
    return bytes(mu.mem_read(0xC0040, 16))


def encrypt_packet(pkt: bytes) -> bytes:
    """RcspAuth.getEncryptedAuthData: 17-byte 00||rand -> 01||E(rand)."""
    if len(pkt) == 17:
        body = pkt[1:]
    elif len(pkt) == 16:
        body = pkt
    else:
        raise ValueError("need 16 or 17 bytes")
    return b"\x01" + encrypt16(body)


if __name__ == "__main__":
    raw = bytes.fromhex(sys.argv[1]) if len(sys.argv) > 1 else bytes(range(16))
    print(encrypt_packet(raw).hex())
