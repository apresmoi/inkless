# PM290 macOS SPP helper

This background app gives IOBluetooth its required main application run loop.
Launch it through LaunchServices with one private request file:

```text
open -W -n .build/InklessSPP.app --args --request /absolute/request.json
```

The JSON request is version 1 and contains `id`, `action`, `name`, optional
`address`, `parentPID`, `jobPath`, `jobBytes`, `jobSHA256`, and `resultPath`.
For `probe`, omit `jobPath` and use zero bytes with an empty digest.

The helper queries `CONFIG?` before sending. A probe completes on a valid
`CONFIG ` response. A print result is complete only after every unchanged job
byte is accepted and a later `63 00` arrives. It never retries. A 42-second
overall watchdog caps all phases and remains below the caller's 45-second
timeout. The parent/request monitor terminates the helper earlier when the
caller exits or cancels.

`--selftest` exercises request validation and the completion matcher without
creating `NSApplication` or touching IOBluetooth.
