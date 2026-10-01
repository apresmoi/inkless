BIN := .build/pm290-cli
SRCS := $(wildcard Sources/*.swift)
TEST_SRCS := $(filter-out Sources/main.swift,$(SRCS)) test/SwiftRegression.swift
TEST_BIN := .build/SwiftRegression
SPP_APP := .build/Pm290SPP.app
SPP_BIN := $(SPP_APP)/Contents/MacOS/Pm290SPPHelper
SDK := $(shell xcrun --show-sdk-path)

.PHONY: all check check-parity clean

all: pm290

check: pm290 $(TEST_BIN)
	$(SPP_BIN) --selftest
	./pm290 print test/fixtures/labelnize/card.png --dry
	test -s "$${PM290_PBM_OUTPUT:-/tmp/pm290/last.pbm}"
	$(TEST_BIN)

# Captured vendor jobs and exported CLI bytes; never connects to Bluetooth.
check-parity: pm290 $(TEST_BIN)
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

pm290: $(BIN) $(SPP_BIN)
	printf '%s\n' '#!/bin/sh' \
		'DIR=$$(cd "$$(dirname "$$0")" && pwd)' \
		'export PM290_HOME="$$DIR"' \
		'exec "$$DIR/.build/pm290-cli" "$$@"' > pm290
	chmod +x pm290

clean:
	rm -rf .build pm290
