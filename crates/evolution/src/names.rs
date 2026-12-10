//! Bot names and ids. A new bot gets a word nobody has had yet; when all words are taken, two words
//! ("VEGA ONYX"). A number ("VEGA 2") only if even that fails.

pub const NAMES: [&str; 412] = [
    "ORION", "NOVA", "EMBER", "PHANTOM", "VEGA", "LYRA", "TITAN", "RAVEN", "ZEPHYR", "ONYX", "ASTRA", "KAIROS",
    "NYX", "QUASAR", "SOLACE", "HALCYON", "CINDER", "AURORA", "VORTEX", "ECHO", "NEBULA", "RIVEN", "SABLE", "CIRRUS",
    "PULSAR", "TEMPEST", "AXIOM", "VESPER", "IONA", "KESTREL", "OBSIDIAN", "PRISM", "RUNE", "SIRIUS", "TALON", "UMBRA",
    "VECTOR", "WRAITH", "XENON", "YARROW", "ZENITH", "BOREAS", "CALYX", "DRACO", "ELARA", "FALCO", "GRYPHON", "HELIX",
    "ALTAIR", "DENEB", "RIGEL", "BETELGEUSE", "ANTARES", "CAPELLA", "POLARIS", "ARCTURUS", "SPICA", "REGULUS", "ALDEBARAN", "CANOPUS",
    "ACHERNAR", "MIRA", "ALCOR", "MIZAR", "CASTOR", "POLLUX", "BELLATRIX", "MINTAKA", "ALNITAK", "SAIPH", "ALHENA", "ELNATH",
    "ALGOL", "MARKAB", "SCHEAT", "ENIF", "ALPHERATZ", "MIRACH", "HAMAL", "MENKAR", "NIHAL", "ARNEB", "ADHARA", "WEZEN",
    "FOMALHAUT", "ALDERAMIN", "KOCHAB", "THUBAN", "DUBHE", "MERAK", "PHECDA", "MEGREZ", "ALIOTH", "ALKAID", "SHAULA", "SARGAS",
    "ATLAS", "HYPERION", "THEIA", "RHEA", "CRIUS", "COEUS", "PHOEBE", "TETHYS", "MNEMOSYNE", "THEMIS", "IAPETUS", "OCEANUS",
    "SELENE", "HELIOS", "EOS", "ASTRAEA", "NEMESIS", "NIKE", "TYCHE", "KRATOS", "ZELOS", "ERIS", "HEBE", "ARES",
    "APOLLO", "ARTEMIS", "HERMES", "ATHENA", "HERA", "DEMETER", "HESTIA", "HADES", "ZEUS", "POSEIDON", "HEPHAESTUS", "PERSEUS",
    "ANDROMEDA", "CASSIOPEIA", "CEPHEUS", "PEGASUS", "HERCULES", "THESEUS", "JASON", "ACHILLES", "HECTOR", "AJAX", "ODYSSEUS", "PENELOPE",
    "ARIADNE", "ELECTRA", "CALLISTO", "EUROPA", "GANYMEDE", "TITANIA", "OBERON", "MIRANDA", "ARIEL", "UMBRIEL", "TRITON", "NEREID",
    "PROTEUS", "LARISSA", "DESPINA", "THALASSA", "NAIAD", "CHARON", "STYX", "KERBEROS", "HYDRA", "DIONE", "ENCELADUS", "MIMAS",
    "IAPETOS", "JANUS", "PANDORA", "PROMETHEUS", "EPIMETHEUS", "HELENE", "TELESTO", "CALYPSO", "DAPHNIS", "ODIN", "FREYA", "THOR",
    "LOKI", "BALDER", "TYR", "FRIGG", "HEIMDALL", "SKADI", "NJORD", "VIDAR", "ULLR", "BRAGI", "IDUNN", "SIF",
    "MIMIR", "YMIR", "FENRIR", "SLEIPNIR", "HUGIN", "MUNIN", "RAGNAR", "SIGURD", "BRYNHILD", "ANUBIS", "HORUS", "OSIRIS",
    "THOTH", "SEKHMET", "BASTET", "PTAH", "AMUN", "SOBEK", "KHONSU", "INDRA", "AGNI", "VAYU", "SURYA", "SOMA",
    "VARUNA", "GARUDA", "NAGA", "ARJUNA", "KARNA", "QUETZAL", "ITZAMNA", "TLALOC", "XOLOTL", "INTI", "PACHA", "VIRACOCHA",
    "KUKULKAN", "GRANITE", "BASALT", "QUARTZ", "JASPER", "AGATE", "BERYL", "TOPAZ", "GARNET", "OPAL", "JADE", "AMBER",
    "CORAL", "COBALT", "NICKEL", "IRIDIUM", "OSMIUM", "TUNGSTEN", "TITANIUM", "CHROME", "ARGON", "NEON", "KRYPTON", "RADON",
    "HELIUM", "LITHIUM", "BORON", "CARBON", "SILICON", "GALLIUM", "INDIUM", "CESIUM", "RUBIDIUM", "CADMIUM", "BISMUTH", "ZIRCON",
    "PYRITE", "MAGMA", "LAVA", "TUNDRA", "TAIGA", "SAVANNA", "STEPPE", "MESA", "CANYON", "GLACIER", "FJORD", "DELTA",
    "ATOLL", "MONSOON", "SIROCCO", "MISTRAL", "CHINOOK", "HARMATTAN", "BORA", "FOEHN", "SOLANO", "LEVANTE", "GREGALE", "OSTRO",
    "PONENTE", "CYCLONE", "TYPHOON", "BLIZZARD", "SQUALL", "GALE", "THUNDER", "LIGHTNING", "STORM", "FROST", "HAIL", "SLEET",
    "MIST", "FALCON", "HAWK", "OSPREY", "CONDOR", "HARRIER", "MERLIN", "SHRIKE", "HERON", "CRANE", "IBIS", "EGRET",
    "LYNX", "PUMA", "JAGUAR", "OCELOT", "CARACAL", "SERVAL", "COUGAR", "PANTHER", "LEOPARD", "CHEETAH", "WOLF", "JACKAL",
    "COBRA", "VIPER", "MAMBA", "PYTHON", "TAIPAN", "ADDER", "KRAIT", "GECKO", "IGUANA", "ORCA", "NARWHAL", "MARLIN",
    "BARRACUDA", "MANTA", "SHARK", "BELUGA", "DOLPHIN", "SEAL", "WALRUS", "KRAKEN", "LEVIATHAN", "CEDAR", "CYPRESS", "JUNIPER",
    "ASPEN", "BIRCH", "ROWAN", "ALDER", "HAZEL", "WILLOW", "SEQUOIA", "BAOBAB", "MAPLE", "SAGE", "THYME", "BASIL",
    "FENNEL", "ANISE", "CLOVE", "SAFFRON", "NUTMEG", "LOTUS", "IRIS", "DAHLIA", "CIPHER", "ENIGMA", "PARADOX", "LEMMA",
    "THEOREM", "VERTEX", "TENSOR", "MATRIX", "SIGMA", "OMEGA", "GAMMA", "KAPPA", "LAMBDA", "THETA", "ZETA", "EPSILON",
    "IOTA", "RHO", "TAU", "UPSILON", "PHI", "CHI", "PSI", "BASTION", "CITADEL", "RAMPART", "PARAPET", "BULWARK",
    "REDOUBT", "TURRET", "DONJON", "BARBICAN", "PALISADE", "MOAT", "GAMBIT", "FIANCHETTO", "ZUGZWANG", "TEMPO", "OUTPOST", "BATTERY",
    "PHALANX", "SKEWER", "DESPERADO", "CASTLE",
];

/// A name no bot has had. `taken`: bot ids; `used_words`: words bots were named from (see `base_word`).
/// An unused word first, then an unused pair of different words. `pick(n)` gives a number below n.
pub fn fresh_name(taken: &std::collections::HashSet<String>, used_words: &std::collections::HashSet<&str>, mut pick: impl FnMut(usize) -> usize) -> String {
    let free: Vec<&str> = NAMES.iter().copied().filter(|w| !used_words.contains(w) && !taken.contains(&slug(w))).collect();
    if !free.is_empty() {
        return free[pick(free.len())].to_string();
    }
    for _ in 0..1000 {
        let name = format!("{} {}", NAMES[pick(NAMES.len())], NAMES[pick(NAMES.len())]);
        if !taken.contains(&slug(&name)) && !name.split(' ').collect::<Vec<_>>().windows(2).any(|w| w[0] == w[1]) {
            return name;
        }
    }
    let base = NAMES[pick(NAMES.len())];
    (2..).map(|n| format!("{base} {n}")).find(|n| !taken.contains(&slug(n))).unwrap()
}

/// The word a bot name starts from: "VEGA 2" → VEGA, "VEGA-R1" → VEGA, "VEGA ONYX" → none.
pub fn base_word(name: &str) -> Option<&'static str> {
    let stem = name.split("-R").next().unwrap_or(name);
    let stem = match stem.rsplit_once(' ') {
        Some((a, n)) if n.chars().all(|c| c.is_ascii_digit()) => a,
        _ => stem,
    };
    NAMES.iter().copied().find(|w| *w == stem)
}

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

    #[test]
    fn names_are_distinct_plain_words() {
        let set: std::collections::HashSet<&str> = NAMES.iter().copied().collect();
        assert_eq!(set.len(), NAMES.len(), "a word is listed twice");
        assert!(NAMES.iter().all(|w| w.len() <= 12 && w.chars().all(|c| c.is_ascii_uppercase())));
        assert_eq!(base_word("VEGA 2"), Some("VEGA"));
        assert_eq!(base_word("VEGA-R3"), Some("VEGA"));
        assert_eq!(base_word("VEGA ONYX"), None);
        assert_eq!(base_word("Мой бот"), None);
    }

    #[test]
    fn fresh_names_do_not_repeat_until_the_words_run_out() {
        use std::collections::HashSet;
        let mut taken = HashSet::new();
        let mut words = HashSet::new();
        let mut x = 7usize;
        let mut pick = |n: usize| {
            x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (x >> 33) % n
        };
        for i in 0..NAMES.len() + 300 {
            let name = fresh_name(&taken, &words, &mut pick);
            assert!(taken.insert(slug(&name)), "{name} repeated");
            if i < NAMES.len() {
                assert!(!name.contains(' '), "a pair before the words ran out: {name}");
            } else {
                assert!(name.contains(' ') && !name.ends_with(|c: char| c.is_ascii_digit()), "{name}");
            }
            if let Some(w) = base_word(&name) {
                words.insert(w);
            }
        }
    }
}
