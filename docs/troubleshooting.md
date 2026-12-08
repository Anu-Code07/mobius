# Troubleshooting

Part of the [Mobius docs](../README.md).

| You see | Do this |
|---|---|
| Anything not working | Run `npx -y @anuraghq/mobius doctor`: it names the problem and the fix. |
| No devices listed | Android: `adb devices` must show `device` (accept the USB debugging prompt). iOS: run `setup-ios` once; for a real iPhone, unlock it and trust this Mac. |
| `DEVICE_LOCKED` | Unlock or wake the phone. For long runs set Auto-Lock to Never. |
| `DEVICE_OFFLINE` "UI never went idle" | The device is busy (an animation, a video, or another automation tool like uiautomator or Appium). Wait and retry, or close the other tool. |
| `No Mobius driver for linux-x64` (or similar) | Prebuilt drivers come for macOS (Apple Silicon, Intel) and Linux (x64, arm64) as optional npm dependencies (`@anuraghq/mobius-driver-<os>-<cpu>`). If npm skipped them (`--omit=optional`), reinstall without that flag. On another platform, build the driver from this repo (`cargo build --release` in `drivers/mobiusagent-driver`) and set `MOBIUS_DRIVER_BIN`. |
| `APPROVAL_REJECTED` on something harmless | The defaults lean safe. Check the reason with `mobius audit export`, then add a narrow `allow` rule for it. |
| `ELEMENT_NOT_FOUND … covered by …` | Something floats over the target (a toolbar, the keyboard). `mobius_tap_text` and `mobius_scroll_until_visible` scroll it into view for you. |
| An approval dialog never appears | It's waiting behind other windows, or you're not on macOS: use `MOBIUS_APPROVAL_WEBHOOK`. |
