# Node does the printing; only the macOS Bluetooth helper needs compiling.
HELPER := packages/inkless/native/macos/build/InklessBluetooth.app

.PHONY: all check clean

all: node_modules $(HELPER)

node_modules: package.json packages/inkless/package.json
	npm install
	touch node_modules

$(HELPER): packages/inkless/native/macos/main.m packages/inkless/native/macos/Info.plist packages/inkless/native/apple/InklessBLEPipe.h packages/inkless/native/apple/InklessBLEPipe.m
	sh packages/inkless/native/macos/build.sh

# No printer needed: dependency rules, captured-job parity, protocols, transports and the CLI.
check: all
	npm run check:deps
	npm test

clean:
	rm -rf packages/inkless/native/macos/build node_modules
