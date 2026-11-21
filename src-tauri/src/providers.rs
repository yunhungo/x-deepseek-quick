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
        if url.as_str().len() > 8192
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
        let google = self.id == "google-ai";
        if google
            && !matches!(url.path(), "/ai" | "/aimode")
            && !(url.path() == "/search"
                && url
                    .query_pairs()
                    .any(|(key, val)| key == "udm" && val == "50"))
        {
            return None;
        }
        let params = url
            .query_pairs()
            .filter(|(key, _)| {
                if google {
                    matches!(key.as_ref(), "udm" | "q" | "aep" | "ntc" | "mtid" | "mstk")
                } else {
                    matches!(
                        key.to_ascii_lowercase().as_str(),
                        "chatid"
                            | "conversationid"
                            | "sessionid"
                            | "chat_id"
                            | "conversation_id"
                            | "session_id"
                    )
                }
            })
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect::<Vec<_>>();
        url.set_query(None);
        if !params.is_empty() {
            url.query_pairs_mut().extend_pairs(params);
        }
        if url.fragment().is_some_and(|fragment| {
            !fragment.starts_with('/')
                || private_path(fragment)
                || !fragment
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"/_-".contains(&byte))
        }) {
            url.set_fragment(None);
        }
        Some(url)
    }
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
    serde_json::from_str(include_str!("../../shared/providers.json"))
        .expect("invalid provider catalog")
});

pub fn get(id: &str) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|provider| provider.id == id)
}

fn ordered_ids(saved: &[String]) -> Vec<String> {
    let mut ids = Vec::with_capacity(PROVIDERS.len());
    for id in saved
        .iter()
        .chain(PROVIDERS.iter().map(|provider| &provider.id))
    {
        if get(id).is_some() && !ids.contains(id) {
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
    provider_order: Vec<String>,
    shortcut: String,
    open_shortcut: String,
    routes: BTreeMap<String, String>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            default_provider: DEEPSEEK.into(),
            provider_order: Vec::new(),
            shortcut: DEFAULT_SHORTCUT.into(),
            open_shortcut: DEFAULT_OPEN_SHORTCUT.into(),
            routes: BTreeMap::new(),
        }
    }
}

pub struct Sessions {
    file: PathBuf,
    preferences: Mutex<Preferences>,
    active: Mutex<String>,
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
        if get(&preferences.default_provider).is_none() {
            preferences.default_provider = DEEPSEEK.into();
        }
        if !shortcut_valid(&preferences.shortcut) {
            preferences.shortcut = DEFAULT_SHORTCUT.into();
        }
        if !shortcut_valid(&preferences.open_shortcut) {
            preferences.open_shortcut = DEFAULT_OPEN_SHORTCUT.into();
        }
        Ok(Self {
            file,
            active: Mutex::new(preferences.default_provider.clone()),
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
        self.active.lock().expect("active provider lock").clone()
    }

    pub fn default_provider(&self) -> String {
        self.preferences
            .lock()
            .expect("preferences lock")
            .default_provider
            .clone()
    }

    pub fn order(&self) -> Vec<String> {
        ordered_ids(
            &self
                .preferences
                .lock()
                .expect("preferences lock")
                .provider_order,
        )
    }

    pub fn set_order(&self, ids: Vec<String>) -> Result<(), String> {
        self.update(|preferences| preferences.provider_order = ordered_ids(&ids))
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

    pub fn set_open_shortcut(&self, shortcut: String) -> Result<(), String> {
        self.update(|preferences| preferences.open_shortcut = shortcut)
    }

    pub fn set_default(&self, id: String) -> Result<(), String> {
        get(&id).ok_or("无效的服务")?;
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

    pub fn switch(&self, window: &WebviewWindow, id: &str) -> Result<(), String> {
        let provider = get(id).ok_or("无效的服务")?;
        let previous = self.active();
        if previous == id {
            return Ok(());
        }
        if let Ok(url) = window.url() {
            self.remember(url);
        }
        let url = self.target(provider);
        *self.active.lock().expect("active provider lock") = id.into();
        if let Err(error) = window.navigate(url) {
            *self.active.lock().expect("active provider lock") = previous;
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
        let saved = ["chatgpt", "retired", "qwen-global", "chatgpt"].map(str::to_owned);
        assert_eq!(
            ordered_ids(&saved),
            [
                "chatgpt",
                "qwen-global",
                "deepseek",
                "qwen-cn",
                "google-ai",
                "doubao"
            ]
        );
    }

    #[test]
    fn only_restores_official_conversation_routes() {
        let cn = get("qwen-cn").unwrap();
        let global = get("qwen-global").unwrap();
        let route = Url::parse("https://chat.qwen.ai/c/abc?access_token=xyz&chatId=123").unwrap();
        assert!(cn.restorable(route.clone()).is_none());
        assert_eq!(
            global.restorable(route).unwrap().as_str(),
            "https://chat.qwen.ai/c/abc?chatId=123"
        );
        assert!(
            global
                .restorable(Url::parse("https://chat.qwen.ai/oauth/callback").unwrap())
                .is_none()
        );
        let google = get("google-ai").unwrap();
        assert!(
            google
                .restorable(Url::parse("https://www.google.com/search?q=ordinary").unwrap())
                .is_none()
        );
        assert!(
            google
                .restorable(Url::parse("https://www.google.com/search?udm=50&q=question").unwrap())
                .is_some()
        );
    }
}
