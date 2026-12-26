use serde::Serialize;
use url::Url;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchTarget {
    pub file_path: String,
    pub meta_json_path: Option<String>,
}

pub fn parse_edraw_uri(raw: &str) -> Option<LaunchTarget> {
    let parsed = Url::parse(raw).ok()?;
    if parsed.scheme() != "edraw" {
        return None;
    }

    let mut file_path: Option<String> = None;
    let mut meta_json_path: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "file" if !v.is_empty() => file_path = Some(v.into_owned()),
            "meta" if !v.is_empty() => meta_json_path = Some(v.into_owned()),
            _ => {}
        }
    }

    file_path.map(|fp| LaunchTarget {
        file_path: fp,
        meta_json_path,
    })
}

pub fn parse_cli_args<I, S>(args: I) -> Option<LaunchTarget>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let items: Vec<String> = args.into_iter().map(|s| s.as_ref().to_string()).collect();
    let mut file_path: Option<String> = None;
    let mut meta_json_path: Option<String> = None;

    let mut idx = 1;
    let mut positional: Option<String> = None;
    while idx < items.len() {
        let arg = &items[idx];
        if let Some(target) = parse_edraw_uri(arg) {
            return Some(target);
        }
        if arg == "--open" && idx + 1 < items.len() {
            file_path = Some(items[idx + 1].clone());
            idx += 2;
            continue;
        }
        if arg == "--meta" && idx + 1 < items.len() {
            meta_json_path = Some(items[idx + 1].clone());
            idx += 2;
            continue;
        }
        if !arg.starts_with('-') && positional.is_none() {
            let lower = arg.to_ascii_lowercase();
            let supported = [
                ".edraw", ".step", ".stp", ".iges", ".igs", ".gltf", ".glb", ".ifc",
            ];
            if supported.iter().any(|ext| lower.ends_with(ext)) {
                positional = Some(arg.clone());
            }
        }
        idx += 1;
    }

    file_path.or(positional).map(|fp| LaunchTarget {
        file_path: fp,
        meta_json_path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_edraw_uri_and_cli_fallback() {
        let uri_target =
            parse_edraw_uri("edraw://open?file=%2Ftmp%2Fbay+01.step&meta=%2Ftmp%2Fbay+01.meta.json")
                .unwrap();
        assert_eq!(uri_target.file_path, "/tmp/bay 01.step");
        assert_eq!(
            uri_target.meta_json_path.as_deref(),
            Some("/tmp/bay 01.meta.json")
        );

        let cli_target = parse_cli_args([
            "DrawTool",
            "--open",
            "/Users/dev/model.step",
            "--meta",
            "/Users/dev/model.meta.json",
        ])
        .unwrap();
        assert_eq!(cli_target.file_path, "/Users/dev/model.step");
        assert_eq!(
            cli_target.meta_json_path.as_deref(),
            Some("/Users/dev/model.meta.json")
        );
    }

    #[test]
    fn parses_positional_edraw_and_cad_args() {
        let edraw = parse_cli_args(["DrawTool", "/tmp/site layout.edraw"]).unwrap();
        assert_eq!(edraw.file_path, "/tmp/site layout.edraw");
        assert_eq!(edraw.meta_json_path, None);

        let step = parse_cli_args(["DrawTool", "--flag", "/tmp/part.STEP"]).unwrap();
        assert_eq!(step.file_path, "/tmp/part.STEP");

        assert!(parse_cli_args(["DrawTool", "/tmp/readme.txt"]).is_none());
    }
}
