use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{
    AppHandle, Url, WebviewUrl, WebviewWindowBuilder,
    webview::{NewWindowResponse, PlatformWebview},
};
use tokio::sync::oneshot;
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL, ICoreWebView2_22,
        ICoreWebView2NavigationCompletedEventArgs2,
    },
    NavigationCompletedEventHandler, WebResourceRequestedEventHandler, take_pwstr,
};
use windows::{
    Win32::System::Com::IStream,
    core::{HSTRING, Interface, PWSTR, w},
};

use super::{Catalog, Snapshot};

static NEXT_WINDOW: AtomicUsize = AtomicUsize::new(0);
static CATALOG_QUERY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
type Reply = Arc<Mutex<Option<oneshot::Sender<Result<Catalog, String>>>>>;

const READ_DIRECTORY: &str = r#"({
  url: location.href,
  frames: Array.from(document.querySelectorAll('iframe[src], frame[src]')).slice(0, 32).map(f => f.src.slice(0, 2048)),
  links: Array.from(document.querySelectorAll('a[href]')).slice(0, 1000).map(a => [a.textContent.trim().slice(0, 180), a.href.slice(0, 2048)])
})"#;

fn send(reply: &Reply, result: Result<Catalog, String>) {
    if let Ok(mut sender) = reply.lock()
        && let Some(sender) = sender.take()
    {
        let _ = sender.send(result);
    }
}

fn wire(view: PlatformWebview, url: Url, reply: Reply) -> windows::core::Result<()> {
    unsafe {
        let core = view.controller().CoreWebView2()?;
        core.Settings()?.SetIsScriptEnabled(false)?;
        core.Settings()?.SetAreDevToolsEnabled(false)?;
        let settings = core.Settings()?;
        settings.SetIsWebMessageEnabled(false)?;
        let env = view.environment();
        let denied = env.CreateWebResourceResponse(
            None::<&IStream>,
            403,
            w!("Forbidden"),
            w!("Cache-Control: no-store"),
        )?;
        let navigate = HSTRING::from(url.as_str());
        let target = url.to_string();
        let allowed_target = target.clone();
        let requested = AtomicBool::new(false);
        let filter = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let request = args.Request()?;
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                let mut method = PWSTR::null();
                request.Method(&mut method)?;
                let method = take_pwstr(method);
                let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
                args.ResourceContext(&mut context)?;
                if method != "GET"
                    || uri != allowed_target
                    || context != COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
                    || requested.swap(true, Ordering::Relaxed)
                {
                    args.SetResponse(&denied)?;
                }
            }
            Ok(())
        }));
        let mut token = 0;
        core.add_WebResourceRequested(&filter, &mut token)?;
        let filter_api: ICoreWebView2_22 = core.cast()?;
        filter_api.AddWebResourceRequestedFilterWithRequestSourceKinds(
            w!("*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
        )?;

        let completed = NavigationCompletedEventHandler::create(Box::new(move |view, args| {
            let Some(view) = view else {
                return Ok(());
            };
            let mut location = PWSTR::null();
            view.Source(&mut location)?;
            if take_pwstr(location) != target {
                return Ok(());
            }
            if let Some(args) = args
                && let Ok(status_source) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()
            {
                let mut status = 0;
                status_source.HttpStatusCode(&mut status)?;
                if !(200..300).contains(&status) {
                    send(
                        &reply,
                        Ok(Catalog {
                            state: "blocked",
                            links: Vec::new(),
                        }),
                    );
                    return Ok(());
                }
            }
            let url = url.clone();
            let completed_reply = reply.clone();
            let handler =
                CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |error, data| {
                    let result = (|| {
                        error.map_err(|error| error.to_string())?;
                        let value: Value =
                            serde_json::from_str(&data).map_err(|error| error.to_string())?;
                        let snapshot: Snapshot = serde_json::from_value(
                            value["result"]["value"].clone(),
                        )
                        .map_err(|_| {
                            "The embedded browser did not provide a catalog page.".to_owned()
                        })?;
                        Ok(super::extract(&url, snapshot))
                    })();
                    send(&completed_reply, result);
                    Ok(())
                }));
            let parameters =
                json!({ "expression": READ_DIRECTORY, "returnByValue": true }).to_string();
            if let Err(error) = view.CallDevToolsProtocolMethod(
                w!("Runtime.evaluate"),
                &HSTRING::from(parameters),
                &handler,
            ) {
                send(&reply, Err(error.to_string()));
            }
            Ok(())
        }));
        core.add_NavigationCompleted(&completed, &mut token)?;
        core.Navigate(&navigate)?;
    }
    Ok(())
}

pub async fn read(app: AppHandle, url: Url) -> Result<Catalog, String> {
    let _guard = CATALOG_QUERY
        .try_lock()
        .map_err(|_| "The firmware catalog is already being checked.")?;
    let (sender, receiver) = oneshot::channel();
    let reply = Arc::new(Mutex::new(Some(sender)));
    let navigation = url.clone();
    let id = NEXT_WINDOW.fetch_add(1, Ordering::Relaxed);
    let window = WebviewWindowBuilder::new(
        &app,
        format!("firmware-catalog-reader-{id}"),
        WebviewUrl::External(Url::parse("about:blank").expect("static URL")),
    )
    .visible(false)
    .incognito(true)
    .on_navigation(move |url| *url == navigation || url.as_str() == "about:blank")
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .on_download(|_, _| false)
    .build()
    .map_err(|error| error.to_string())?;
    let initialized = window.with_webview(move |view| {
        if let Err(error) = wire(view, url, reply.clone()) {
            send(&reply, Err(error.to_string()));
        }
    });
    let result = match initialized {
        Err(error) => Err(error.to_string()),
        Ok(()) => match tokio::time::timeout(Duration::from_secs(15), receiver).await {
            Ok(Ok(result)) => result,
            _ => Ok(Catalog {
                state: "blocked",
                links: Vec::new(),
            }),
        },
    };
    let _ = window.close();
    result
}
