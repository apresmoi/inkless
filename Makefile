APP := .build/Pm290Print.app
BIN := $(APP)/Contents/MacOS/Pm290Print
SRCS := $(wildcard Sources/*.swift)
SDK := $(shell xcrun --show-sdk-path)

.PHONY: all check clean

all: $(BIN) pm290

check: pm290
	./pm290 selftest --dry

$(BIN): $(SRCS) Info.plist
	mkdir -p $(APP)/Contents/MacOS
	cp Info.plist $(APP)/Contents/Info.plist
	swiftc -O -parse-as-library \
		-sdk "$(SDK)" \
		-import-objc-header Sources/cc.h \
		-framework Foundation -framework CoreBluetooth -framework AppKit -framework Security -framework IOBluetooth \
		-o $(BIN) $(SRCS)

pm290: $(BIN)
	printf '%s\n' '#!/bin/sh' \
		'DIR=$$(cd "$$(dirname "$$0")" && pwd)' \
		'export PM290_HOME="$$DIR"' \
		'exec "$$DIR/.build/Pm290Print.app/Contents/MacOS/Pm290Print" "$$@"' > pm290
	chmod +x pm290

clean:
	rm -rf .build pm290
