/// Sanitizes Hibi JSON asset/config files before `serde_json` parsing:
/// - Strips UTF-8 BOM (`\u{FEFF}`)
/// - Strips `//` line comments and `/* ... */` block comments outside string literals
/// - Strips trailing commas before `}` or `]` outside string literals
pub fn sanitize_json(input: &str) -> String {
    let trimmed = input.strip_prefix('\u{feff}').unwrap_or(input);
    let mut no_comments = String::with_capacity(trimmed.len());
    let chars: Vec<char> = trimmed.chars().collect();
    let len = chars.len();
    let mut i = 0;
    let mut in_string = false;
    let mut escaped = false;

    while i < len {
        let ch = chars[i];
        if in_string {
            no_comments.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if ch == '"' {
            in_string = true;
            no_comments.push(ch);
            i += 1;
        } else if ch == '/' && i + 1 < len && chars[i + 1] == '/' {
            i += 2;
            while i < len && chars[i] != '\n' && chars[i] != '\r' {
                i += 1;
            }
        } else if ch == '/' && i + 1 < len && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < len && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(len);
        } else {
            no_comments.push(ch);
            i += 1;
        }
    }

    strip_trailing_commas(&no_comments)
}

fn strip_trailing_commas(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut i = 0;
    let mut in_string = false;
    let mut escaped = false;

    while i < len {
        let ch = chars[i];
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
        } else if ch == ',' {
            let mut j = i + 1;
            while j < len && chars[j].is_whitespace() {
                j += 1;
            }
            if j < len && (chars[j] == '}' || chars[j] == ']' || chars[j] == ',') {
                // Skip trailing or duplicate commas
                i += 1;
            } else {
                out.push(ch);
                i += 1;
            }
        } else {
            out.push(ch);
            i += 1;
        }
    }

    out
}

pub fn parse_lenient_json<T: serde::de::DeserializeOwned>(raw: &str) -> Result<T, serde_json::Error> {
    let cleaned = sanitize_json(raw);
    serde_json::from_str(&cleaned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_bom_comments_and_trailing_commas() {
        let raw = "\u{feff}{\n// header comment\n\"a\": \"http://example.com//not-comment\",\n\"b\": [1, 2, ],\n}\n";
        let val: serde_json::Value = parse_lenient_json(raw).expect("should parse");
        assert_eq!(val["a"], "http://example.com//not-comment");
        assert_eq!(val["b"], serde_json::json!([1, 2]));
    }
}
