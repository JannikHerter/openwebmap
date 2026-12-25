//! Ported from protomaps/basemaps (BSD-3-Clause): names/OsmNames.java. Without `pgf:*`, the encoding for
//! scripts whose letters the map can't join.

use super::number::{java_length, number_at_start};
use super::script::{script_of, segment_by_script};
use super::{SetAttrs, value};
use crate::feature::Feature;
use crate::model::Tags;

/// The languages of `name:xx` the tiles have, sorted.
const LANGUAGES: [&str; 41] = [
    "ar", "bg", "cs", "da", "de", "el", "en", "es", "et", "fa", "fi", "fr", "ga", "he", "hi", "hr", "hu",
    "id", "it", "ja", "ko", "lt", "lv", "mr", "mt", "ne", "nl", "no", "pl", "pt", "ro", "ru", "sk", "sl",
    "sv", "tr", "uk", "ur", "vi", "zh-Hans", "zh-Hant",
];

/// The attributes of a name's first, second and third part.
const PARTS: [(&str, &str); 3] = [("name", "script"), ("name2", "script2"), ("name3", "script3")];

pub fn is_allowed(key: &str) -> bool {
    key.strip_prefix("name:").is_some_and(|language| LANGUAGES.binary_search(&language).is_ok())
}

/// The name, split by script, and the names in other languages.
pub fn set_names(feature: &mut Feature, tags: &Tags, min_zoom: i32) {
    set_names_with(feature, tags, tags.get("name"), min_zoom);
}

/// `set_names` with another name than the tag's.
pub fn set_names_with(feature: &mut Feature, tags: &Tags, name: Option<&str>, min_zoom: i32) {
    if let Some(name) = name {
        for (part, (name_key, script_key)) in segment_by_script(name).iter().zip(PARTS) {
            feature.set_text_from(min_zoom, name_key, Some(part));
            let script = script_of(part);
            if script != "Latin" && script != "Generic" {
                feature.set_from(min_zoom, script_key, script);
            }
        }
    }
    for (key, text) in tags.iter().filter(|(key, _)| is_allowed(key)) {
        feature.set_text_from(min_zoom, key.to_owned(), Some(text));
    }

    // Use name:zh for the two written forms if they aren't there
    if let Some(chinese) = value(tags, "name:zh") {
        for key in ["name:zh-Hant", "name:zh-Hans"] {
            if !tags.has(key) {
                feature.set_from(min_zoom, key, chinese);
            }
        }
    }
}

/// Short codes ("CA" for California), but no numbers. 58% of the state/province nodes have ref values.
pub fn set_refs(feature: &mut Feature, tags: &Tags, min_zoom: i32) {
    for (key, text) in tags.iter() {
        if (key == "ref" || key.starts_with("ref:")) && java_length(text) < 5 {
            let number_length = number_at_start(text).map_or(0, |(_, length)| length);
            if number_length != text.len() {
                feature.set_text_from(min_zoom, key.to_owned(), Some(text));
            }
        }
    }
}
