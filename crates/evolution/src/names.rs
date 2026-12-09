//! Bot names and ids. Names are plain words; a repeated name gets a number ("VEGA 2").

pub const NAMES: [&str; 48] = [
    "ORION", "NOVA", "EMBER", "PHANTOM", "VEGA", "LYRA", "TITAN", "RAVEN", "ZEPHYR", "ONYX", "ASTRA", "KAIROS",
    "NYX", "QUASAR", "SOLACE", "HALCYON", "CINDER", "AURORA", "VORTEX", "ECHO", "NEBULA", "RIVEN", "SABLE", "CIRRUS",
    "PULSAR", "TEMPEST", "AXIOM", "VESPER", "IONA", "KESTREL", "OBSIDIAN", "PRISM", "RUNE", "SIRIUS", "TALON", "UMBRA",
    "VECTOR", "WRAITH", "XENON", "YARROW", "ZENITH", "BOREAS", "CALYX", "DRACO", "ELARA", "FALCO", "GRYPHON", "HELIX",
];

/// Lowercase id made of ASCII letters, digits and dashes.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').chars().take(40).collect()
}

/// A display name typed by the owner: letters (any alphabet), digits, spaces, dashes; 1–24 characters.
pub fn clean_name(text: &str) -> Option<String> {
    let t: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let ok = !t.is_empty()
        && t.chars().count() <= 24
        && t.chars().all(|c| c.is_alphanumeric() || c == ' ' || c == '-');
    ok.then_some(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_and_names() {
        assert_eq!(slug("VEGA 2"), "vega-2");
        assert_eq!(slug("PHANTOM-R1"), "phantom-r1");
        assert_eq!(clean_name("  Мой   бот 1 "), Some("Мой бот 1".into()));
        assert_eq!(clean_name("<script>"), None);
        assert_eq!(clean_name(""), None);
        assert_eq!(clean_name(&"a".repeat(25)), None);
    }
}
