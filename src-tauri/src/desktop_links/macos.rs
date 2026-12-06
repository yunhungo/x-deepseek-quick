// @created 2026-12-06
// @description 从隔离的 WebKit 点击监听接收外链并按请求打开默认浏览器
// @author yunhungo

use std::{
    path::PathBuf,
    process::{Command, Stdio},
};

use block2::RcBlock;
use objc2::{DefinedClass, MainThreadOnly, define_class, rc::Retained, runtime::ProtocolObject};
use objc2_app_kit::{NSRunningApplication, NSWorkspace, NSWorkspaceOpenConfiguration};
use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString, NSURL, ns_string};
use objc2_web_kit::{
    WKContentWorld, WKScriptMessage, WKScriptMessageHandler, WKUserContentController, WKUserScript,
    WKUserScriptInjectionTime, WKWebViewConfiguration,
};
use serde::Deserialize;
use url::Url;

use super::{DesktopLinks, open_in_foreground};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum OpenMode {
    Foreground,
    Background,
}

#[derive(Deserialize)]
struct LinkClick {
    href: String,
    mode: OpenMode,
}

struct LinkPolicy {
    links: DesktopLinks,
    workspace: Url,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = LinkPolicy]
    struct LinkClickHandler;

    unsafe impl NSObjectProtocol for LinkClickHandler {}

    unsafe impl WKScriptMessageHandler for LinkClickHandler {
        #[allow(non_snake_case)]
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        unsafe fn userContentController_didReceiveScriptMessage(
            &self,
            _controller: &WKUserContentController,
            message: &WKScriptMessage,
        ) {
            // SAFETY: WebKit delivers these objects on the main thread.
            let (source, body) = unsafe {
                let frame = message.frameInfo();
                if !frame.isMainFrame() {
                    return;
                }
                let Some(source) = frame.request().URL().and_then(|url| url.absoluteString())
                else {
                    return;
                };
                let Ok(body) = message.body().downcast::<NSString>() else {
                    return;
                };
                (source, body)
            };
            let Ok(source) = Url::parse(&source.to_string()) else {
                return;
            };
            let Ok(click) = serde_json::from_str::<LinkClick>(&body.to_string()) else {
                return;
            };
            let policy = self.ivars();
            let Some(url) =
                policy
                    .links
                    .clicked_external_url(source, &policy.workspace, &click.href)
            else {
                return;
            };
            match click.mode {
                OpenMode::Foreground => open_in_foreground(&url),
                OpenMode::Background => open_in_background(&url),
            }
        }
    }
);

impl DesktopLinks {
    pub(crate) fn install_macos_handler(
        &self,
        config: &WKWebViewConfiguration,
        workspace: Url,
    ) -> Result<(), serde_json::Error> {
        let script = NSString::from_str(&self.script(Some(&workspace))?);
        let handler = LinkClickHandler::alloc(config.mtm()).set_ivars(LinkPolicy {
            links: self.clone(),
            workspace,
        });
        // SAFETY: configuration and handler belong to the main thread. The
        // controller retains the script and exposes the handler in this world only.
        unsafe {
            let handler: Retained<LinkClickHandler> = objc2::msg_send![super(handler), init];
            let world =
                WKContentWorld::worldWithName(ns_string!("DSQuickDesktopLinks"), config.mtm());
            let controller = config.userContentController();
            controller.addScriptMessageHandler_contentWorld_name(
                ProtocolObject::from_ref(&*handler),
                &world,
                ns_string!("dsqOpenExternalLink"),
            );
            let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
                WKUserScript::alloc(config.mtm()),
                &script,
                WKUserScriptInjectionTime::AtDocumentStart,
                true,
                &world,
            );
            controller.addUserScript(&script);
        }
        Ok(())
    }
}

fn open_in_background(url: &Url) {
    let Some(native_url) = NSURL::URLWithString(&NSString::from_str(url.as_str())) else {
        eprintln!("DSQuick: 无法在后台打开外链");
        return;
    };
    let workspace = NSWorkspace::sharedWorkspace();
    // Chrome may activate itself when Launch Services delivers a URL. Its
    // command-line switch keeps an existing browser window and tab inactive.
    if let Some(executable) = running_chrome_executable(&workspace, &native_url) {
        let url = url.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let status = Command::new(executable)
                .args(["--open-in-background", "--", url.as_str()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            if !status.is_ok_and(|status| status.success()) {
                if let Some(url) = NSURL::URLWithString(&NSString::from_str(url.as_str())) {
                    request_background_open(&NSWorkspace::sharedWorkspace(), &url);
                }
            }
        });
        return;
    }
    request_background_open(&workspace, &native_url);
}

fn running_chrome_executable(workspace: &NSWorkspace, url: &NSURL) -> Option<PathBuf> {
    let application = workspace.URLForApplicationToOpenURL(url)?;
    let bundle = NSBundle::bundleWithURL(&application)?;
    let chrome = ns_string!("com.google.Chrome");
    if &*bundle.bundleIdentifier()? != chrome {
        return None;
    }
    let version = bundle
        .objectForInfoDictionaryKey(ns_string!("CFBundleShortVersionString"))?
        .downcast::<NSString>()
        .ok()?;
    // Chrome 158 is the first version verified to support this switch.
    let major = version.to_string().split('.').next()?.parse::<u32>().ok()?;
    if major < 158 {
        return None;
    }
    let running = NSRunningApplication::runningApplicationsWithBundleIdentifier(chrome);
    if !running
        .to_vec()
        .iter()
        .any(|app| app.isFinishedLaunching() && app.bundleURL().as_deref() == Some(&*application))
    {
        return None;
    }
    bundle.executableURL()?.to_file_path()
}

fn request_background_open(workspace: &NSWorkspace, url: &NSURL) {
    let configuration = NSWorkspaceOpenConfiguration::configuration();
    configuration.setActivates(false);
    let completion = RcBlock::new(|app: *mut NSRunningApplication, error: *mut NSError| {
        if app.is_null() || !error.is_null() {
            eprintln!("DSQuick: 无法在后台打开默认浏览器");
        }
    });
    workspace.openURL_configuration_completionHandler(url, &configuration, Some(&completion));
}
