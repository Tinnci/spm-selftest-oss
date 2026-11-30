#[cfg(any(windows, test))]
use serde::Deserialize;
use serde::Serialize;
use tauri::AppHandle;
#[cfg(any(windows, test))]
use tauri::Url;

#[derive(Serialize)]
pub struct Catalog {
    state: &'static str,
    links: Vec<CatalogLink>,
}

#[derive(Serialize)]
struct CatalogLink {
    name: String,
    url: String,
}

#[cfg(any(windows, test))]
#[derive(Deserialize)]
struct Snapshot {
    url: String,
    frames: Vec<String>,
    links: Vec<(String, String)>,
}

const CATALOG_URL: Option<&str> = option_env!("SPM_FIRMWARE_CATALOG_URL");

pub fn configured() -> bool {
    cfg!(windows) && CATALOG_URL.is_some()
}

#[cfg(any(windows, test))]
fn endpoint(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|error| error.to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("The configured firmware catalog must be a plain HTTP(S) page URL.".into());
    }
    Ok(url)
}

#[cfg(any(windows, test))]
fn allowed_link(url: &Url, catalog: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.origin() == catalog.origin()
        && url.username().is_empty()
        && url.password().is_none()
}

#[cfg(any(windows, test))]
fn extract(catalog: &Url, snapshot: Snapshot) -> Catalog {
    let source_matches = Url::parse(&snapshot.url).is_ok_and(|url| url == *catalog);
    let outside_frame = snapshot.frames.iter().any(|frame| {
        if frame.is_empty() || frame == "about:blank" {
            return false;
        }
        !catalog
            .join(frame)
            .is_ok_and(|url| allowed_link(&url, catalog))
    });
    if !source_matches || outside_frame {
        return Catalog {
            state: "blocked",
            links: Vec::new(),
        };
    }
    let mut seen = std::collections::HashSet::new();
    let links = snapshot
        .links
        .into_iter()
        .filter_map(|(name, url)| {
            let mut url = catalog.join(&url).ok()?;
            if !allowed_link(&url, catalog) {
                return None;
            }
            let part = url.path_segments()?.next_back()?;
            let extension = part.rsplit_once('.')?.1.to_ascii_lowercase();
            if ![
                "pac", "zip", "rar", "7z", "img", "tar", "tgz", "gz", "txt", "xml",
            ]
            .contains(&extension.as_str())
            {
                return None;
            }
            let name = if name.trim().is_empty() {
                part.to_owned()
            } else {
                name
            };
            url.set_fragment(None);
            seen.insert(url.as_str().to_owned()).then(|| CatalogLink {
                name,
                url: url.into(),
            })
        })
        .take(100)
        .collect::<Vec<_>>();
    Catalog {
        state: if links.is_empty() { "empty" } else { "ready" },
        links,
    }
}

#[tauri::command]
pub async fn read_firmware_catalog(app: AppHandle) -> Result<Catalog, String> {
    #[cfg(windows)]
    {
        let url =
            endpoint(CATALOG_URL.ok_or("This package does not configure a firmware catalog.")?)?;
        return windows_catalog::read(app, url).await;
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("The embedded firmware catalog is available on Windows.".into())
    }
}

#[cfg(windows)]
mod windows_catalog;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_http_catalog_without_credentials_or_options() {
        assert!(endpoint("http://server.invalid:8080/").is_ok());
        assert!(endpoint("http://user:pass@server.invalid/").is_err());
        assert!(endpoint("file:///tmp/index.html").is_err());
        assert!(endpoint("http://server.invalid/?query=1").is_err());
    }

    #[test]
    fn catalog_filters_departures_and_identifies_gateway_frames() {
        let url = endpoint("http://server.invalid:8080/").unwrap();
        let snapshot = Snapshot {
            url: url.to_string(),
            frames: vec![],
            links: vec![
                ("PAC".into(), "build.pac".into()),
                ("Duplicate".into(), "build.pac#file".into()),
                (
                    "External".into(),
                    "http://external.invalid/build.pac".into(),
                ),
                (
                    "Other port".into(),
                    "http://server.invalid:8081/build.pac".into(),
                ),
                ("Image".into(), "/mtk/boot.img".into()),
                ("Directory".into(), "/firmware/".into()),
            ],
        };
        let result = extract(&url, snapshot);
        assert_eq!(result.state, "ready");
        assert_eq!(result.links.len(), 2);
        assert_eq!(result.links[0].url, "http://server.invalid:8080/build.pac");

        let result = extract(
            &url,
            Snapshot {
                url: url.to_string(),
                frames: vec!["http://gateway.invalid/warning/index.html".into()],
                links: vec![("PAC".into(), "build.pac".into())],
            },
        );
        assert_eq!(result.state, "blocked");
        assert!(result.links.is_empty());
    }
}
