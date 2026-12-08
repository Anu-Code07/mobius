# Tools

Part of the [Mobius docs](../README.md).

| Tool | What it does |
|---|---|
| `device_list` | Connected emulators, simulators and USB phones |
| `device_capabilities` | What this device can and can't do, with known limitations |
| `observe` | Screen as a compact, masked element list (`screenshot: true` adds an image) |
| `wait_for` | Wait until text appears/disappears or an app is in front (no fixed sleeps) |
| `tap` | Element (preferred) or `x,y`; `mode: single \| long \| double`; optional `expect` |
| `type` | Type into a field; `submit` presses Enter; typed text is never logged |
| `scroll` / `swipe` | Scroll content, or a raw gesture |
| `press_key` | `back`, `home`, `recents`, `enter` |
| `list_apps` / `open_app` / `open_url` | Apps and links |

### `mobius_*` tools: the full device toolkit, with safety built in

The full toolkit for driving, testing and inspecting apps. By default an agent gets a core set of ~20 tools; set `MOBIUS_TOOLS=full` for all of them (~100), or `MOBIUS_TOOLS=qa` for the testing set. Every call goes through Mobius's policy gate, approvals and audit. Tools that can act, authenticate or capture beyond the screen need your approval; tools that read text return it masked. Set `MOBIUS_MOBILE_ALIASES=1` to also register each `mobius_*` tool under its `mobile_*` name.

| Group | Tools |
|---|---|
| **Devices** | `mobius_list_available_devices`, `mobius_get_device_info`, `mobius_get_screen_size`, `mobius_get_orientation`, `mobius_set_orientation`, `mobius_set_location`, `mobius_get_device_logs` |
| **Apps** | `mobius_list_apps`, `mobius_launch_app`, `mobius_restart_app`, `mobius_terminate_app`, `mobius_get_foreground_app`. These need your approval: `mobius_install_app`, `mobius_uninstall_app`, `mobius_clear_app_data` |
| **Screen** | `mobius_list_elements_on_screen`, `mobius_take_screenshot`, `mobius_save_screenshot` |
| **Act** | `mobius_click_on_screen_at_coordinates`, `mobius_double_tap_on_screen`, `mobius_long_press_on_screen_at_coordinates`, `mobius_swipe_on_screen`, `mobius_type_keys`, `mobius_press_button`, `mobius_open_url`, `mobius_clipboard`, `mobius_batch_commands` |
| **Smart actions** | `mobius_tap_text` (by visible text, even on unlabeled buttons via OCR), `mobius_scroll_until_visible`, `mobius_wait_for`, `mobius_wait_until_idle`, `mobius_assert_on_screen` (QA pass/fail), `mobius_fill_text` (replace, any language), `mobius_hide_keyboard`, `mobius_press_keys`, `mobius_pinch` |
| **Read the screen** | `mobius_snapshot` (text with `@e5` refs), `mobius_screen_diff` (only what changed), `mobius_read_screen_text` (OCR), `mobius_element_screenshot` |
| **Quality** | `mobius_performance_report` (launch, CPU, memory + leak trend, FPS/jank, battery, crashes; HTML; budgets → pass/fail), `mobius_accessibility_audit`, `mobius_visual_check` (baseline + pixel diff), `mobius_bug_report` (one shareable HTML), `mobius_watch_crashes`, `mobius_list_crashes`, `mobius_get_crash`, `mobius_test_deep_link` |
| **Device state** | `mobius_set_dark_mode`, `mobius_set_font_scale`, `mobius_set_app_locale`, `mobius_set_battery`, `mobius_set_network`, `mobius_device_setting`. Need approval: `mobius_set_permission`, `mobius_device_setting_write`, `mobius_reboot_device` |
| **Simulation** | `mobius_play_gps_route`, `mobius_send_push_notification` (simulators), `mobius_list_notifications` (codes masked). Needs approval: `mobius_simulate_biometric` |
| **Files & media** | `mobius_list_files`, `mobius_pull_file`, `mobius_get_app_path`, `mobius_stop_screen_recording`, `mobius_record_flow_start/stop`, `mobius_replay_flow` (every step through the gate). Need approval: `mobius_push_file`, `mobius_start_screen_recording` |
| **Web views** (Android and iPhone) | `mobius_list_webviews`, `mobius_webview_dom` (masked). Needs approval: `mobius_webview_eval`. On iPhone, turn on Settings › Apps › Safari › Advanced › Web Inspector |
| **App functions** (Android 16+) | `mobius_list_app_functions`; `mobius_call_app_function` calls an action an app declares for AI agents (AppFunctions). Read-only functions (get/list/search…) go through; anything else asks unless a task grant covers it; blocked apps stay blocked |
| **Task grants** | `mobius_request_grant`, `mobius_end_grant` |
| **Plain-English tests** | `mobius_test_start` → drive the app → `mobius_assert_on_screen` (each check is recorded) → `mobius_test_finish` writes PASS / FAIL / INCONCLUSIVE as HTML + JUnit XML. A test passes only if the agent says so, every check passed, and at least one check was made. Agents also get a `test` prompt (in Claude Code: `/mcp__mobius__test`) |
| **Reports** | `mobius_session_report`: a shareable HTML page of the session from the signed audit log |
| **Emulators & simulators** | `mobius_boot_device`, `mobius_shutdown_device` |

### Driver: mobiusagent-driver

Mobius ships its own device driver in Rust ([`drivers/mobiusagent-driver`](../drivers/mobiusagent-driver)): Android emulators and phones (adb plus a small on-device helper), real iPhones over USB or Wi-Fi, and iOS simulators. One binary, also usable on its own as a CLI. [Benchmarks](../drivers/mobiusagent-driver/README.md): faster than the leading alternative on every operation measured, warm and cold, on both platforms.

### Errors agents can act on

`STALE_ELEMENT` · `AMBIGUOUS_TARGET` · `ELEMENT_NOT_FOUND` · `APPROVAL_REJECTED` · `APPROVAL_EXPIRED` · `POLICY_BLOCKED` · `LOOP_DETECTED` · `DEVICE_LOCKED` · `DEVICE_NOT_FOUND` · `APP_NOT_INSTALLED` · `UNSUPPORTED_CAPABILITY` · `OUTCOME_UNKNOWN` · `TIMEOUT` · `INVALID_INPUT`

Each error comes with a `hint` telling the agent what to do next.
