// @created 2026-11-18
// @description 将桌面聊天站外链接交给默认浏览器并保留官网登录
// @author yunhungo

use std::collections::BTreeMap;

use tauri::{Wry, webview::NewWindowResponse};
use url::Url;

use crate::providers::PROVIDERS;

#[cfg(target_os = "macos")]
mod macos;

const SIGN_IN_HOSTS: &[&str] = &[
    "accounts.google.com",
    "appleid.apple.com",
    "account.apple.com",
    "auth.openai.com",
    "auth0.openai.com",
    "login.live.com",
    "login.microsoftonline.com",
    "open.weixin.qq.com",
];

#[derive(Clone)]
pub(crate) struct DesktopLinks {
    sites: BTreeMap<&'static str, Vec<String>>,
}

impl DesktopLinks {
    pub(crate) fn new(deepseek_home: &Url) -> Self {
        let mut sites: BTreeMap<_, _> = PROVIDERS
            .iter()
            .map(|provider| {
                let origins = provider
                    .hosts()
                    .iter()
                    .map(|host| format!("https://{host}"))
                    .collect();
                (provider.id.as_str(), origins)
            })
            .collect();
        let deepseek_origin = deepseek_home.origin().ascii_serialization();
        let deepseek: &mut Vec<String> = sites.get_mut("deepseek").expect("DeepSeek provider");
        if !deepseek.contains(&deepseek_origin) {
            deepseek.push(deepseek_origin);
        }
        Self { sites }
    }

    pub(crate) fn script(&self, workspace: Option<&Url>) -> Result<String, serde_json::Error> {
        let sites = serde_json::to_string(&self.sites)?;
        let sign_in = serde_json::to_string(SIGN_IN_HOSTS)?;
        let workspace = serde_json::to_string(&workspace.map(Url::as_str))?;
        Ok(format!(
            "{}({sites}, {sign_in}, {workspace});",
            include_str!("../scripts/desktop-links.js").trim_end()
        ))
    }

    #[cfg(any(target_os = "macos", test))]
    fn clicked_external_url(&self, mut source: Url, workspace: &Url, target: &str) -> Option<Url> {
        source.set_query(None);
        source.set_fragment(None);
        let active = if &source == workspace {
            // The local workspace has no same-site or embedded sign-in exceptions.
            ""
        } else if source.scheme() == "https" {
            let origin = source.origin().ascii_serialization();
            *self
                .sites
                .iter()
                .find(|(_, origins)| origins.contains(&origin))?
                .0
        } else {
            return None;
        };
        let url = Url::parse(target).ok()?;
        self.opens_in_browser(&url, active).then_some(url)
    }

    fn opens_in_browser(&self, url: &Url, active: &str) -> bool {
        if !matches!(url.scheme(), "https" | "http") {
            return false;
        }
        let Some(host) = url.host_str() else {
            return false;
        };
        if self.sites.contains_key(active) && is_secure_origin(url) && SIGN_IN_HOSTS.contains(&host)
        {
            return false;
        }
        let origin = url.origin().ascii_serialization();
        let site = self
            .sites
            .get(active)
            .is_some_and(|origins| origins.contains(&origin));
        let search_redirect = url.path() == "/url" && self.sites["google-ai"].contains(&origin);
        !site || search_redirect
    }

    pub(crate) fn popup(&self, url: &Url, active: &str) -> NewWindowResponse<Wry> {
        if self.opens_in_browser(url, active) {
            open_in_foreground(url);
            NewWindowResponse::Deny
        } else if crate::navigation_allowed(url) {
            NewWindowResponse::Allow
        } else {
            NewWindowResponse::Deny
        }
    }
}

fn open_in_foreground(url: &Url) {
    if open::that_detached(url.as_str()).is_err() {
        eprintln!("DSQuick: 无法打开默认浏览器");
    }
}

fn is_secure_origin(url: &Url) -> bool {
    url.scheme() == "https" && url.port().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn click_requests_accept_supported_site_and_workspace_links() {
        let links = DesktopLinks::new(&Url::parse("https://chat.deepseek.com/").unwrap());
        let target = "https://example.com/reference";
        let workspace = Url::parse("tauri://localhost/workspace.html").unwrap();
        for source in PROVIDERS
            .iter()
            .map(|provider| provider.home())
            .chain([Url::parse("tauri://localhost/workspace.html?chat=example#reference").unwrap()])
        {
            assert_eq!(
                links.clicked_external_url(source.clone(), &workspace, target),
                Some(Url::parse(target).unwrap()),
                "{source}"
            );
        }
        let redirect = "https://www.google.com/url?q=https%3A%2F%2Fexample.com";
        assert!(
            links
                .clicked_external_url(
                    Url::parse("https://www.google.com/search?udm=50").unwrap(),
                    &workspace,
                    redirect,
                )
                .is_some()
        );
    }

    #[test]
    fn click_requests_enforce_source_and_popup_policy() {
        let links = DesktopLinks::new(&Url::parse("https://chat.deepseek.com/").unwrap());
        let workspace = Url::parse("tauri://localhost/workspace.html").unwrap();
        for source in [
            "https://chatgpt.com.example.com/",
            "https://accounts.google.com/",
            "http://chatgpt.com/",
            "tauri://other/workspace.html",
            "tauri://localhost/index.html",
        ] {
            assert!(
                links
                    .clicked_external_url(
                        Url::parse(source).unwrap(),
                        &workspace,
                        "https://example.com/",
                    )
                    .is_none(),
                "{source}"
            );
        }
        let source = Url::parse("https://gemini.google.com/app").unwrap();
        for target in [
            "https://gemini.google.com/app/example",
            "https://accounts.google.com/ServiceLogin",
            "file:///tmp/file",
            "javascript:void(0)",
            "about:blank",
            "blob:https://gemini.google.com/example",
            "/relative",
        ] {
            assert!(
                links
                    .clicked_external_url(source.clone(), &workspace, target)
                    .is_none(),
                "{target}"
            );
        }
    }

    #[test]
    fn sends_external_links_and_search_redirects_to_the_browser() {
        let links = DesktopLinks::new(&Url::parse("https://chat.deepseek.com/").unwrap());
        for (href, active) in [
            ("https://example.com/article", "chatgpt"),
            ("https://chat.qwen.ai/", "chatgpt"),
            ("http://localhost:3000/", "chatgpt"),
            (
                "https://www.google.com/url?q=https%3A%2F%2Fexample.com",
                "google-ai",
            ),
            ("https://accounts.google.com.example.com/signin", "chatgpt"),
        ] {
            assert!(
                links.opens_in_browser(&Url::parse(href).unwrap(), active),
                "{href}"
            );
        }
    }

    #[test]
    fn keeps_provider_aliases_downloads_and_login_popups_embedded() {
        let links = DesktopLinks::new(&Url::parse("https://custom.example.com:8443/").unwrap());
        for (href, active) in [
            ("https://chatgpt.com/c/thread", "chatgpt"),
            ("https://www.chatgpt.com/c/thread", "chatgpt"),
            ("https://custom.example.com:8443/chat", "deepseek"),
            ("https://www.google.com/search?udm=50", "google-ai"),
            ("https://accounts.google.com/o/oauth2/v2/auth", "chatgpt"),
            ("https://appleid.apple.com/auth/authorize", "chatgpt"),
            ("about:blank", "chatgpt"),
            ("blob:https://chatgpt.com/file", "chatgpt"),
        ] {
            assert!(
                matches!(
                    links.popup(&Url::parse(href).unwrap(), active),
                    NewWindowResponse::Allow
                ),
                "{href}"
            );
        }
        for href in ["file:///etc/passwd", "javascript:alert(1)"] {
            assert!(
                matches!(
                    links.popup(&Url::parse(href).unwrap(), "chatgpt"),
                    NewWindowResponse::Deny
                ),
                "{href}"
            );
        }
    }

    #[test]
    fn gemini_keeps_google_sign_in_embedded_and_opens_external_links_in_the_browser() {
        let links = DesktopLinks::new(&Url::parse("https://chat.deepseek.com/").unwrap());
        for href in [
            "https://gemini.google.com/app/ab0123456789cdef",
            "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2Fapp",
            "https://accounts.google.com/v3/signin/identifier",
            "https://accounts.google.com/AccountChooser",
        ] {
            assert!(
                matches!(
                    links.popup(&Url::parse(href).unwrap(), "gemini"),
                    NewWindowResponse::Allow
                ),
                "{href}"
            );
        }
        for href in [
            "https://support.google.com/gemini/answer/13275745",
            "https://www.google.com/url?q=https%3A%2F%2Fexample.com",
            "https://example.com/article",
            "https://accounts.google.com.example.com/signin",
            "https://accounts.google.com:8443/ServiceLogin",
            "http://accounts.google.com/ServiceLogin",
        ] {
            assert!(
                links.opens_in_browser(&Url::parse(href).unwrap(), "gemini"),
                "{href}"
            );
        }
    }
}
