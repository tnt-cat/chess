//! Wall-clock time for dates and save pacing. The browser (wasm32) has no system clock
//! for Rust: there the page sets the time before every call with `set_now_ms`.

use std::sync::atomic::{AtomicU64, Ordering};

static BROWSER_NOW_MS: AtomicU64 = AtomicU64::new(0);

/// Sets the current time, milliseconds since 1970 (browser build only; ignored natively).
pub fn set_now_ms(ms: u64) {
    BROWSER_NOW_MS.store(ms, Ordering::Relaxed);
}

/// Milliseconds since 1970.
pub fn now_ms() -> u64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
    }
    #[cfg(target_arch = "wasm32")]
    {
        BROWSER_NOW_MS.load(Ordering::Relaxed)
    }
}

/// `2026-12-09T21:02:06Z` for `ms` since 1970.
pub fn iso(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}
