// @created 2026-11-18
// @description 管理桌面服务选择、可恢复链接和启动偏好
// @author yunhungo

use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    sync::{LazyLock, Mutex},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewWindow};
use url::Url;

const DEEPSEEK: &str = "deepseek";
const MAX_ROUTE_LENGTH: usize = 8192;
pub const DEFAULT_SHORTCUT: &str = "Ctrl+M";
#[cfg(target_os = "macos")]
const DEFAULT_OPEN_SHORTCUT: &str = "Super+Space";
#[cfg(not(target_os = "macos"))]
const DEFAULT_OPEN_SHORTCUT: &str = "Ctrl+Space";

#[derive(Deserialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub region: Option<String>,
    home: String,
    hosts: Vec<String>,
}

impl Provider {
    pub(crate) fn hosts(&self) -> &[String] {
        &self.hosts
    }

    pub fn home(&self) -> Url {
        Url::parse(&self.home).expect("invalid built-in provider URL")
    }

    pub fn label(&self) -> String {
        match &self.region {
            Some(region) => format!("{} · {region}", self.name),
            None => self.name.clone(),
        }
    }

    fn restorable(&self, mut url: Url) -> Option<Url> {
        if url.as_str().len() > MAX_ROUTE_LENGTH
            || url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || !self
                .hosts
                .iter()
                .any(|host| Some(host.as_str()) == url.host_str())
            || url.path().contains('%')
            || private_path(url.path())
        {
            return None;
        }
        if self.id == "gemini" {
            if !gemini_app_path(url.path()) {
                return None;
            }
            url.set_query(None);
            url.set_fragment(None);
            return Some(url);
        }
        // The extension catalog only uses the shared conversation query policy.
        let keep_param = if self.id == "google-ai" {
            if !google_ai_path(&url) {
                return None;
            }
            google_ai_param
        } else {
            conversation_param
        };
        let params = url
            .query_pairs()
            .filter(|(key, _)| keep_param(key))
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect::<Vec<_>>();
        url.set_query(None);
        if !params.is_empty() {
            url.query_pairs_mut().extend_pairs(params);
        }
        if url.fragment().is_some_and(|fragment| {
            fragment.len() < 2
                || !fragment.starts_with('/')
                || private_path(fragment)
                || !fragment
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"/_-".contains(&byte))
        }) {
            url.set_fragment(None);
        }
        (url.as_str().len() <= MAX_ROUTE_LENGTH).then_some(url)
    }
}

fn conversation_param(key: &str) -> bool {
    matches!(
        key.to_ascii_lowercase().as_str(),
        "chatid" | "conversationid" | "sessionid" | "chat_id" | "conversation_id" | "session_id"
    )
}

fn google_ai_path(url: &Url) -> bool {
    matches!(url.path(), "/ai" | "/aimode")
        || (url.path() == "/search"
            && url
                .query_pairs()
                .any(|(key, val)| key == "udm" && val == "50"))
}

fn google_ai_param(key: &str) -> bool {
    matches!(key, "udm" | "q" | "aep" | "ntc" | "mtid" | "mstk")
}

fn gemini_app_path(path: &str) -> bool {
    let path = if let Some(account_path) = path.strip_prefix("/u/") {
        let Some((account, app)) = account_path.split_once('/') else {
            return false;
        };
        if account.is_empty() || !account.bytes().all(|byte| byte.is_ascii_digit()) {
            return false;
        }
        app
    } else {
        path.strip_prefix('/').unwrap_or(path)
    };
    path == "app"
        || path
            .strip_prefix("app/")
            .is_some_and(|id| id.len() == 16 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn private_path(path: &str) -> bool {
    path.split('/').any(|segment| {
        matches!(
            segment.to_ascii_lowercase().as_str(),
            "auth"
                | "api"
                | "account"
                | "accounts"
                | "oauth"
                | "oauth2"
                | "sso"
                | "callback"
                | "login"
                | "log-in"
                | "logout"
                | "log-out"
                | "signin"
                | "sign-in"
                | "signup"
                | "sign-up"
                | "signout"
                | "sign-out"
        )
    })
}

pub static PROVIDERS: LazyLock<Vec<Provider>> = LazyLock::new(|| {
    let mut providers: Vec<Provider> =
        serde_json::from_str(include_str!("../../shared/providers.json"))
            .expect("invalid provider catalog");
    let desktop: Vec<Provider> = serde_json::from_str(include_str!("../desktop-providers.json"))
        .expect("invalid desktop provider catalog");
    providers.extend(desktop);
    providers
});

pub fn get(id: &str) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|provider| provider.id == id)
}

pub(crate) fn workspace_url(app: &AppHandle) -> Result<Url, String> {
    let base = if tauri::is_dev() {
        app.config()
            .build
            .dev_url
            .clone()
            .ok_or("找不到开发服务器")?
    } else if cfg!(target_os = "windows") {
        Url::parse("http://tauri.localhost/").unwrap()
    } else {
        Url::parse("tauri://localhost/").unwrap()
    };
    base.join("workspace.html")
        .map_err(|error| error.to_string())
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ApiChat {
    pub id: String,
    pub name: String,
}

fn valid_chat_id(id: &str) -> bool {
    let Some(uuid) = id.strip_prefix("workspace:") else {
        return false;
    };
    uuid.len() == 36
        && uuid.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
            }
        })
}

fn ordered_ids(saved: &[String], chats: &[ApiChat]) -> Vec<String> {
    let mut ids = Vec::with_capacity(PROVIDERS.len());
    for id in saved
        .iter()
        .chain(PROVIDERS.iter().map(|provider| &provider.id))
        .chain(chats.iter().map(|chat| &chat.id))
    {
        if (get(id).is_some() || chats.iter().any(|chat| &chat.id == id)) && !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    ids
}

pub fn shortcut_valid(shortcut: &str) -> bool {
    let mut parts = shortcut.split('+').collect::<Vec<_>>();
    let Some(key) = parts.pop() else { return false };
    let mut unique = parts.clone();
    unique.sort_unstable();
    unique.dedup();
    (key == "Space"
        || (key.len() == 1
            && key
                .bytes()
                .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())))
        && parts.len() == unique.len()
        && parts
            .iter()
            .all(|part| matches!(*part, "Ctrl" | "Alt" | "Shift" | "Super"))
        && parts
            .iter()
            .any(|part| matches!(*part, "Ctrl" | "Alt" | "Super"))
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Preferences {
    default_provider: String,
    api_chats: Vec<ApiChat>,
    provider_order: Vec<String>,
    shortcut: String,
    open_shortcut: String,
    pin_shortcut: String,
    always_on_top: bool,
    routes: BTreeMap<String, String>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            default_provider: DEEPSEEK.into(),
            api_chats: Vec::new(),
            provider_order: Vec::new(),
            shortcut: DEFAULT_SHORTCUT.into(),
            open_shortcut: DEFAULT_OPEN_SHORTCUT.into(),
            pin_shortcut: String::new(),
            always_on_top: false,
            routes: BTreeMap::new(),
        }
    }
}

struct ServiceSelection {
    current: String,
    previous: Option<String>,
}

pub struct Sessions {
    file: PathBuf,
    preferences: Mutex<Preferences>,
    selection: Mutex<ServiceSelection>,
    deepseek_home: Url,
}

impl Sessions {
    pub fn load(app: &AppHandle, deepseek_home: Url) -> Result<Self, String> {
        let file = app
            .path()
            .app_config_dir()
            .map_err(|error| error.to_string())?
            .join("providers.json");
        let mut preferences: Preferences = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        preferences.api_chats.retain(|chat| valid_chat_id(&chat.id));
        if !ordered_ids(&[], &preferences.api_chats).contains(&preferences.default_provider) {
            preferences.default_provider = DEEPSEEK.into();
        }
        if !preferences.shortcut.is_empty() && !shortcut_valid(&preferences.shortcut) {
            preferences.shortcut = DEFAULT_SHORTCUT.into();
        }
        if !preferences.open_shortcut.is_empty() && !shortcut_valid(&preferences.open_shortcut) {
            preferences.open_shortcut = DEFAULT_OPEN_SHORTCUT.into();
        }
        if !preferences.pin_shortcut.is_empty() && !shortcut_valid(&preferences.pin_shortcut) {
            preferences.pin_shortcut.clear();
        }
        Ok(Self {
            file,
            selection: Mutex::new(ServiceSelection {
                current: preferences.default_provider.clone(),
                previous: None,
            }),
            preferences: Mutex::new(preferences),
            deepseek_home,
        })
    }

    fn update(&self, edit: impl FnOnce(&mut Preferences)) -> Result<(), String> {
        let mut preferences = self.preferences.lock().expect("preferences lock");
        let mut next = preferences.clone();
        edit(&mut next);
        if next == *preferences {
            return Ok(());
        }
        let dir = self.file.parent().expect("providers config directory");
        let temporary = self.file.with_extension("tmp");
        let contents = serde_json::to_vec_pretty(&next).map_err(|error| error.to_string())?;
        fs::create_dir_all(dir)
            .and_then(|_| fs::write(&temporary, contents))
            .and_then(|_| fs::rename(&temporary, &self.file))
            .map_err(|error| error.to_string())?;
        *preferences = next;
        Ok(())
    }

    pub fn active(&self) -> String {
        self.selection
            .lock()
            .expect("service selection lock")
            .current
            .clone()
    }

    pub fn recent(&self) -> (String, Option<String>) {
        let selection = self.selection.lock().expect("service selection lock");
        (selection.current.clone(), selection.previous.clone())
    }

    pub fn default_provider(&self) -> String {
        self.preferences
            .lock()
            .expect("preferences lock")
            .default_provider
            .clone()
    }

    pub fn order(&self) -> Vec<String> {
        let preferences = self.preferences.lock().expect("preferences lock");
        ordered_ids(&preferences.provider_order, &preferences.api_chats)
    }

    pub fn label(&self, id: &str) -> Option<String> {
        get(id).map(Provider::label).or_else(|| {
            self.preferences
                .lock()
                .expect("preferences lock")
                .api_chats
                .iter()
                .find(|chat| chat.id == id)
                .map(|chat| chat.name.clone())
        })
    }

    pub fn sync_chats(&self, chats: Vec<ApiChat>) -> Result<(), String> {
        if chats
            .iter()
            .any(|chat| !valid_chat_id(&chat.id) || chat.name.trim().is_empty())
        {
            return Err("聊天入口无效".into());
        }
        self.update(|prefs| {
            prefs.api_chats = chats;
            prefs.provider_order = ordered_ids(&prefs.provider_order, &prefs.api_chats);
            if !prefs.provider_order.contains(&prefs.default_provider) {
                prefs.default_provider = DEEPSEEK.into();
            }
        })
    }

    pub fn set_order(&self, ids: Vec<String>) -> Result<(), String> {
        self.update(|prefs| prefs.provider_order = ordered_ids(&ids, &prefs.api_chats))
    }

    pub fn shortcut(&self) -> String {
        self.preferences
            .lock()
            .expect("preferences lock")
            .shortcut
            .clone()
    }

    pub fn open_shortcut(&self) -> String {
        self.preferences
            .lock()
            .expect("preferences lock")
            .open_shortcut
            .clone()
    }

    pub fn pin_shortcut(&self) -> String {
        self.preferences
            .lock()
            .expect("preferences lock")
            .pin_shortcut
            .clone()
    }

    pub fn set_pin_shortcut(&self, shortcut: String) -> Result<(), String> {
        self.update(|preferences| preferences.pin_shortcut = shortcut)
    }

    pub fn always_on_top(&self) -> bool {
        self.preferences
            .lock()
            .expect("preferences lock")
            .always_on_top
    }

    pub fn set_always_on_top(&self, pinned: bool) -> Result<(), String> {
        self.update(|preferences| preferences.always_on_top = pinned)
    }

    pub fn set_open_shortcut(&self, shortcut: String) -> Result<(), String> {
        self.update(|preferences| preferences.open_shortcut = shortcut)
    }

    pub fn set_default(&self, id: String) -> Result<(), String> {
        self.label(&id).ok_or("无效的服务")?;
        self.update(|preferences| preferences.default_provider = id)
    }

    pub fn set_shortcut(&self, shortcut: String) -> Result<(), String> {
        self.update(|preferences| preferences.shortcut = shortcut)
    }

    pub fn target(&self, provider: &Provider) -> Url {
        self.preferences
            .lock()
            .expect("preferences lock")
            .routes
            .get(&provider.id)
            .filter(|href| href.encode_utf16().count() <= MAX_ROUTE_LENGTH)
            .and_then(|href| Url::parse(href).ok())
            .and_then(|url| provider.restorable(url))
            .unwrap_or_else(|| {
                if provider.id == DEEPSEEK {
                    self.deepseek_home.clone()
                } else {
                    provider.home()
                }
            })
    }

    pub fn remember(&self, url: Url) {
        let active = self.active();
        let Some(url) = get(&active).and_then(|provider| provider.restorable(url)) else {
            return;
        };
        if let Err(error) = self.update(|preferences| {
            preferences.routes.insert(active, url.into());
        }) {
            eprintln!("DSQuick: 无法保存服务链接 ({error})");
        }
    }

    pub fn destination(&self, app: &AppHandle, id: &str) -> Result<Url, String> {
        if let Some(provider) = get(id) {
            return Ok(self.target(provider));
        }
        self.label(id).ok_or("无效的服务")?;
        let mut url = workspace_url(app)?;
        url.query_pairs_mut().append_pair("chat", id);
        Ok(url)
    }

    pub fn switch(&self, window: &WebviewWindow, id: &str) -> Result<(), String> {
        let url = self.destination(window.app_handle(), id)?;
        let active = self.active();
        if active == id {
            return Ok(());
        }
        if let Ok(url) = window.url() {
            self.remember(url);
        }
        let previous = std::mem::replace(
            &mut *self.selection.lock().expect("service selection lock"),
            ServiceSelection {
                current: id.into(),
                previous: Some(active),
            },
        );
        if let Err(error) = window.navigate(url) {
            *self.selection.lock().expect("service selection lock") = previous;
            return Err(error.to_string());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_service_order_preserves_supported_services() {
        let saved = ["chatgpt", "doubao", "qwen-global", "doubao"].map(str::to_owned);
        assert_eq!(
            ordered_ids(&saved, &[]),
            [
                "chatgpt",
                "doubao",
                "qwen-global",
                "deepseek",
                "qwen-cn",
                "google-ai",
                "gemini"
            ]
        );
    }

    #[test]
    fn api_chats_can_be_reordered_and_cannot_supply_a_navigation_url() {
        let id = "workspace:20000000-0000-4000-8000-000000000001".to_string();
        assert!(valid_chat_id(&id));
        for invalid in [
            "workspace:../../settings",
            "deepseek",
            "https://example.org",
            "workspace:1",
        ] {
            assert!(!valid_chat_id(invalid));
        }
        let chats = vec![ApiChat {
            id: id.clone(),
            name: "本地模型".into(),
        }];
        assert_eq!(
            ordered_ids(&[id.clone(), "retired".into(), id.clone()], &chats),
            std::iter::once(id)
                .chain(PROVIDERS.iter().map(|p| p.id.clone()))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn only_restores_official_conversation_routes() {
        let deepseek = get("deepseek").unwrap();
        let doubao = get("doubao").unwrap();
        let route =
            Url::parse("https://www.doubao.com/chat/abc?access_token=xyz&chatId=123").unwrap();
        assert!(deepseek.restorable(route.clone()).is_none());
        assert_eq!(
            doubao.restorable(route).unwrap().as_str(),
            "https://www.doubao.com/chat/abc?chatId=123"
        );
        assert!(
            doubao
                .restorable(Url::parse("https://www.doubao.com/oauth/callback").unwrap())
                .is_none()
        );
    }

    #[test]
    fn shared_conversation_routes_match_the_extension_contract() {
        #[derive(Deserialize)]
        struct Fixture {
            provider: String,
            input: String,
            expected: Option<String>,
        }

        let fixtures: Vec<Fixture> = serde_json::from_str(include_str!(
            "../../scripts/tests/provider-routes.fixtures.json"
        ))
        .unwrap();
        for fixture in fixtures {
            let provider = get(&fixture.provider).unwrap();
            let restore = |href: &str| {
                Url::parse(href)
                    .ok()
                    .and_then(|url| provider.restorable(url))
                    .map(String::from)
            };
            assert_eq!(
                restore(&fixture.input),
                fixture.expected,
                "{}",
                fixture.input
            );
            if let Some(expected) = fixture.expected.as_deref() {
                assert_eq!(restore(expected).as_deref(), Some(expected));
            }
        }
    }

    #[test]
    fn route_length_is_bounded_before_and_after_canonical_encoding() {
        let provider = get("doubao").unwrap();
        let base = "https://www.doubao.com/chat?chatId=";
        let limit = format!("{base}{}", "a".repeat(MAX_ROUTE_LENGTH - base.len()));
        let restore = |href: &str| {
            provider
                .restorable(Url::parse(href).unwrap())
                .map(String::from)
        };
        assert_eq!(restore(&limit).as_deref(), Some(limit.as_str()));
        for suffix in [
            "a".repeat(MAX_ROUTE_LENGTH),
            "字".repeat(1000),
            "~".repeat(3000),
        ] {
            assert_eq!(restore(&format!("{base}{suffix}")), None);
        }
    }

    #[test]
    fn google_ai_mode_uses_its_desktop_path_and_query_policy() {
        let provider = get("google-ai").unwrap();
        let restore = |href: &str| {
            provider
                .restorable(Url::parse(href).unwrap())
                .map(String::from)
        };
        for (path, expected) in [
            (
                "/ai?q=a%20b&chatId=discard&token=discard",
                Some("/ai?q=a+b"),
            ),
            (
                "/aimode?mtid=12&mstk=34&ntc=1&aep=2",
                Some("/aimode?mtid=12&mstk=34&ntc=1&aep=2"),
            ),
            (
                "/search?udm=50&q=topic&utm_source=discard",
                Some("/search?udm=50&q=topic"),
            ),
            ("/search?q=topic", None),
            ("/search?udm=14&q=topic", None),
            ("/search?UDM=50&q=topic", None),
            ("/ai/", None),
            ("/oauth/callback?udm=50", None),
        ] {
            let base = "https://www.google.com";
            assert_eq!(
                restore(&format!("{base}{path}")),
                expected.map(|path| format!("{base}{path}"))
            );
        }
    }

    #[test]
    fn gemini_restores_only_app_routes_without_query_or_fragment() {
        let provider = get("gemini").unwrap();
        assert_eq!(provider.home().as_str(), "https://gemini.google.com/app");
        for (input, expected) in [
            ("/app?hl=zh-CN&utm_source=web", Some("/app")),
            (
                "/app/ab0123456789cdef?utm_source=web&chatId=other&access_token=secret#/oauth",
                Some("/app/ab0123456789cdef"),
            ),
            (
                "/u/1/app/ab0123456789cdef?authuser=0&continue=external#/settings",
                Some("/u/1/app/ab0123456789cdef"),
            ),
            ("/u/0/app", Some("/u/0/app")),
            ("/u/x/app/ab0123456789cdef", None),
            ("//app", None),
            ("/app/ab0123456789cdef/other", None),
            ("/app/%61b0123456789cdef", None),
            ("/app/oauth", None),
            ("/app/abcdef", None),
            ("/share/abc123", None),
            ("/gem/abc123", None),
            ("/oauth/callback?code=secret", None),
        ] {
            let base = "https://gemini.google.com";
            let url = Url::parse(&format!("{base}{input}")).unwrap();
            assert_eq!(
                provider.restorable(url).map(String::from),
                expected.map(|path| format!("{base}{path}")),
                "{input}"
            );
        }
        for href in [
            "https://accounts.google.com/v3/signin/identifier",
            "https://gemini.google.com.example.org/app",
            "https://gemini.google.com:8443/app",
            "https://user@gemini.google.com/app",
            "http://gemini.google.com/app",
        ] {
            assert!(
                provider.restorable(Url::parse(href).unwrap()).is_none(),
                "{href}"
            );
        }
    }
}
