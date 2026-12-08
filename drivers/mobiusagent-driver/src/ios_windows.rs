//! iOS on Windows: not available (WebDriverAgent needs Xcode on a Mac). The Windows driver is Android-only; these
//! stand-ins keep main.rs free of cfg branches.
use serde_json::Value;

type R<T> = Result<T, String>;
const NO_IOS: &str = "iPhones and iOS simulators need macOS (Xcode); on Windows Mobius drives Android devices";

pub fn is_ios(_id: &str) -> bool { false }
pub fn devices() -> Vec<Value> { Vec::new() }
pub fn simctl(_args: &[&str]) -> R<Value> { Err(NO_IOS.into()) }
pub fn handle(_op: &str, _udid: &str, _req: &Value, _max_jpeg: impl Fn(&[u8], u32) -> R<Value>) -> R<Value> { Err(NO_IOS.into()) }
pub fn perf_session(_udid: &str, _req: &Value, _secs: u64) -> R<(Value, Vec<crate::report::Sample>)> { Err(NO_IOS.into()) }
pub fn record(_udid: &str, _output: &str, _limit_s: u64) -> i32 { eprintln!("{NO_IOS}"); 1 }
pub fn wda_host(_udid: &str) -> i32 { eprintln!("{NO_IOS}"); 1 }
