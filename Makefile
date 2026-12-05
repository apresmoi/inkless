BIN := .build/inkless-cli
SRCS := $(wildcard Sources/*.swift)
TEST_SRCS := $(filter-out Sources/main.swift,$(SRCS)) test/SwiftRegression.swift
TEST_BIN := .build/SwiftRegression
SPP_APP := .build/InklessSPP.app
SPP_BIN := $(SPP_APP)/Contents/MacOS/InklessSPPHelper
SDK := $(shell xcrun --show-sdk-path)

.PHONY: all check check-parity clean

all: inkless

check: inkless $(TEST_BIN)
	$(SPP_BIN) --selftest
	./inkless print test/fixtures/labelnize/card.png --dry
	test -s "$${INKLESS_PBM_OUTPUT:-/tmp/inkless/last.pbm}"
	$(TEST_BIN)

# Captured vendor jobs and exported CLI bytes; never connects to Bluetooth.
check-parity: inkless $(TEST_BIN)
	$(TEST_BIN) --parity-only
	node --test site/test/parity.test.js

$(TEST_BIN): $(TEST_SRCS)
	mkdir -p .build
	swiftc -O -parse-as-library \
		-sdk "$(SDK)" \
		-framework Foundation -framework AppKit -framework CoreText \
		-o $(TEST_BIN) $(TEST_SRCS)

$(BIN): $(SRCS)
	mkdir -p .build
	swiftc -O -parse-as-library \
		-sdk "$(SDK)" \
		-framework Foundation -framework AppKit -framework CoreText \
		-o $(BIN) $(SRCS)

$(SPP_BIN): Native/SPP/main.m Native/SPP/Info.plist
	mkdir -p $(SPP_APP)/Contents/MacOS
	cp Native/SPP/Info.plist $(SPP_APP)/Contents/Info.plist
	clang -O2 -fobjc-arc -Wall -Wextra -Werror \
		-framework AppKit -framework IOBluetooth -o $(SPP_BIN) Native/SPP/main.m
	codesign --force --sign - $(SPP_APP)

inkless: $(BIN) $(SPP_BIN)
	printf '%s\n' '#!/bin/sh' \
		'DIR=$$(cd "$$(dirname "$$0")" && pwd)' \
		'export INKLESS_HOME="$$DIR"' \
		'exec "$$DIR/.build/inkless-cli" "$$@"' > inkless
	chmod +x inkless

clean:
	rm -rf .build inkless
