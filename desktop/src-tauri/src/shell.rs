//! The app's presence outside its window: native notifications, the menu-bar (tray) item and the
//! global shortcuts. What to notify and when lives in the webview (src/notify/policy.ts); this
//! side only delivers, and turns clicks into events.
//!
//! Notifications have no action buttons (no Apple Developer account yet). tauri-plugin-notification
//! cannot report a click on desktop, so a click is recognised by its effect: the app is activated
//! shortly after a notification was shown, and the session it was about gets selected.
//! In `tauri dev` the notification is posted under Terminal's identity (there is no bundle yet);
//! if delivery fails, the error is logged and returned to the webview, which shows it in-app.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

use crate::window::{clamp_frame, Rect};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

const TRAY_ID: &str = "stack";
/// The menu-bar popover: a second window, hidden until the tray icon is clicked.
const POPOVER: &str = "tray";
const POPOVER_W: f64 = 340.0;
const POPOVER_H: f64 = 200.0;
/// Gap between the menu bar and the popover.
const POPOVER_GAP: f64 = 4.0;
/// A click on the icon this soon after the popover lost focus is the click that closed it.
const BLUR_GRACE: Duration = Duration::from_millis(300);
/// A focus this soon after a notification is taken as a click on it.
const CLICK_WINDOW: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Shell {
    last_notice: Mutex<Option<(String, Instant)>>,
    last_model: Mutex<Option<TrayModel>>,
    /// When the popover last hid because it lost focus.
    popover_blurred: Mutex<Option<Instant>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TrayEntry {
    #[serde(rename = "worktreeId")]
    pub worktree_id: String,
    pub label: String,
    pub allow: Option<u32>,
    /// What that session asks ("Bash: npm test"): the Allow item names it and sends it back as `expect`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<String>,
}

/// The Allow item's text: the request itself, cut to fit a menu.
fn allow_text(e: &TrayEntry) -> String {
    let what = e.ask.as_deref().map(|a| a.lines().next().unwrap_or("").trim()).filter(|a| !a.is_empty());
    match what {
        Some(a) if a.chars().count() > 60 => format!("    Allow · {}…", a.chars().take(59).collect::<String>()),
        Some(a) => format!("    Allow · {a}"),
        None => format!("    Allow · {}", e.label),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TrayModel {
    pub title: String,
    pub needs: Vec<TrayEntry>,
    pub review: Vec<TrayEntry>,
    pub dnd: bool,
    /// The 5-hour percent the icon's ring shows; none when unknown.
    #[serde(default)]
    pub percent: Option<f64>,
    /// "Start stackd at login" is on (filled in here from the plist, not sent by the webview).
    #[serde(default)]
    pub login: bool,
}

/// One line of the tray menu, before it becomes a native item.
#[derive(Debug, Clone, PartialEq)]
pub enum Row {
    Header(String),
    Item { id: String, text: String },
    Check { id: String, text: String, on: bool },
    Separator,
}

pub const SHOW_LABEL: &str = "Show Stack  ⌃⌥⌘S";
pub const MANAGER_LABEL: &str = "Manager  ⌃⌥⌘M";

/// Needing you (each with Allow when it is a permission prompt), ready for review, then the fixed items.
pub fn menu_rows(m: &TrayModel) -> Vec<Row> {
    let mut rows = Vec::new();
    if !m.needs.is_empty() {
        rows.push(Row::Header("Needs you".into()));
        for e in &m.needs {
            rows.push(Row::Item { id: format!("go:{}", e.worktree_id), text: e.label.clone() });
            if let Some(i) = e.allow {
                rows.push(Row::Item { id: format!("allow:{i}:{}", e.worktree_id), text: allow_text(e) });
            }
        }
        rows.push(Row::Separator);
    }
    if !m.review.is_empty() {
        rows.push(Row::Header("Ready for review".into()));
        rows.extend(m.review.iter().map(|e| Row::Item { id: format!("go:{}", e.worktree_id), text: e.label.clone() }));
        rows.push(Row::Separator);
    }
    rows.push(Row::Item { id: "show".into(), text: SHOW_LABEL.into() });
    rows.push(Row::Item { id: "manager".into(), text: MANAGER_LABEL.into() });
    rows.push(Row::Item { id: "settings".into(), text: "Settings…  ⌘,".into() });
    for (id, text) in [("mode:full", "Full mode"), ("mode:half", "Half mode"), ("mode:float", "Float mode")] {
        rows.push(Row::Item { id: id.into(), text: text.into() });
    }
    rows.push(Row::Check { id: "dnd".into(), text: "Do not disturb".into(), on: m.dnd });
    rows.push(Row::Check { id: "login".into(), text: "Start stackd at login".into(), on: m.login });
    rows.push(Row::Separator);
    rows.push(Row::Item { id: "quit".into(), text: "Quit".into() });
    rows
}

#[derive(Debug, PartialEq)]
pub enum MenuAction {
    Go(String),
    Allow(String, u32),
    Show,
    Manager,
    Settings,
    /// "full" / "half" / "float".
    Mode(String),
    Dnd,
    Login,
    Quit,
}

pub fn parse_menu_id(id: &str) -> Option<MenuAction> {
    match id {
        "show" => Some(MenuAction::Show),
        "manager" => Some(MenuAction::Manager),
        "settings" => Some(MenuAction::Settings),
        "dnd" => Some(MenuAction::Dnd),
        "login" => Some(MenuAction::Login),
        "quit" => Some(MenuAction::Quit),
        _ => {
            if let Some(mode) = id.strip_prefix("mode:") {
                return Some(MenuAction::Mode(mode.to_string()));
            }
            if let Some(rest) = id.strip_prefix("go:") {
                return Some(MenuAction::Go(rest.to_string()));
            }
            let rest = id.strip_prefix("allow:")?;
            let (idx, wt) = rest.split_once(':')?;
            Some(MenuAction::Allow(wt.to_string(), idx.parse().ok()?))
        }
    }
}

fn build_menu(app: &AppHandle, m: &TrayModel) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for row in menu_rows(m) {
        match row {
            Row::Header(t) => menu.append(&MenuItem::with_id(app, "header", t, false, None::<&str>)?)?,
            Row::Item { id, text } => menu.append(&MenuItem::with_id(app, id, text, true, None::<&str>)?)?,
            Row::Check { id, text, on } => menu.append(&CheckMenuItem::with_id(app, id, text, true, on, None::<&str>)?)?,
            Row::Separator => menu.append(&PredefinedMenuItem::separator(app)?)?,
        }
    }
    Ok(menu)
}

const ICON_PX: u32 = 36;

/// The menu-bar ring as RGBA, black on transparent (a template image: macOS tints it for the menu bar).
/// A faint track all round, and over it the arc of `percent` (0-100) from 12 o'clock, clockwise.
/// With no percent, only a plain ring.
pub fn ring_pixels(n: u32, percent: Option<f64>) -> Vec<u8> {
    let c = n as f64 / 2.0;
    let radius = n as f64 * 0.34;
    let half = n as f64 * 0.075;
    let frac = percent.filter(|p| p.is_finite()).map(|p| (p / 100.0).clamp(0.0, 1.0));
    let mut px = Vec::with_capacity((n * n * 4) as usize);
    for y in 0..n {
        for x in 0..n {
            let (dx, dy) = (x as f64 + 0.5 - c, y as f64 + 0.5 - c);
            let ring = (half - (dx.hypot(dy) - radius).abs() + 0.5).clamp(0.0, 1.0);
            // Clockwise from the top, in 0..1.
            let turn = (dx.atan2(-dy) / std::f64::consts::TAU).rem_euclid(1.0);
            let alpha = match frac {
                None => ring,
                Some(f) if turn < f => ring,
                Some(_) => ring * 0.32,
            };
            px.extend_from_slice(&[0, 0, 0, (alpha * 255.0).round() as u8]);
        }
    }
    px
}

fn ring_icon(percent: Option<f64>) -> Image<'static> {
    Image::new_owned(ring_pixels(ICON_PX, percent), ICON_PX, ICON_PX)
}

/// Where the popover goes: centred under the tray icon, kept inside the screen's work area.
/// All in logical units; `icon` is the icon's rect.
pub fn popover_frame(icon: Rect, size: (f64, f64), work: Rect) -> Rect {
    let want = Rect { x: icon.x + icon.w / 2.0 - size.0 / 2.0, y: icon.y + icon.h + POPOVER_GAP, w: size.0, h: size.1 };
    clamp_frame(work, want, (0.0, 0.0))
}

pub fn show_app(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn toggle_app(w: &WebviewWindow) {
    if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
        let _ = w.hide();
    } else {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn on_menu(app: &AppHandle, id: &str) {
    match parse_menu_id(id) {
        Some(MenuAction::Go(wt)) => {
            show_app(app);
            let _ = app.emit("app://select", wt);
        }
        Some(MenuAction::Allow(wt, idx)) => {
            // The request the menu named: stackd refuses when the agent is no longer asking exactly that.
            let ask = app.state::<Shell>().last_model.lock().unwrap().as_ref()
                .and_then(|m| m.needs.iter().find(|e| e.worktree_id == wt && e.allow == Some(idx)))
                .and_then(|e| e.ask.clone());
            let mut body = serde_json::json!({ "worktreeId": wt, "windowIndex": idx, "answer": "allow" });
            if let Some(a) = ask {
                body["expect"] = serde_json::Value::String(a);
            }
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = crate::stackd::request(&crate::stackd::socket_path(), "POST", "/commands/respondPermission", Some(&body)).await {
                    eprintln!("tray: Allow failed: {e}");
                    let _ = app.notification().builder().title("Allow not sent").body(e).show();
                }
            });
        }
        Some(MenuAction::Show) => show_app(app),
        Some(MenuAction::Manager) => {
            show_app(app);
            let _ = app.emit("app://manager", ());
        }
        Some(MenuAction::Settings) => {
            show_app(app);
            let _ = app.emit("menu://settings", ());
        }
        Some(MenuAction::Mode(m)) => {
            show_app(app);
            let _ = app.emit("menu://mode", m);
        }
        Some(MenuAction::Dnd) => {
            let _ = app.emit("tray://dnd", ());
        }
        Some(MenuAction::Login) => {
            let on = crate::launchd::home_dir().map(|h| crate::launchd::is_installed(&h)).unwrap_or(false);
            if let Err(e) = set_login(app, !on) {
                eprintln!("tray: start stackd at login failed: {e}");
                let _ = app.emit("stackd://login-error", e);
            }
        }
        Some(MenuAction::Quit) => app.exit(0),
        None => {}
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let model = TrayModel { title: String::new(), percent: None, needs: vec![], review: vec![], dnd: false, login: false };
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(ring_icon(None))
        .icon_as_template(true)
        .title(&model.title)
        .tooltip("Stack")
        .menu(&build_menu(app, &model)?)
        // Left click opens the popover; the native menu stays on right click.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| on_menu(app, e.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                toggle_popover(tray.app_handle(), rect);
            }
        })
        .build(app)
}

fn create_popover(app: &AppHandle) -> tauri::Result<()> {
    let win = WebviewWindowBuilder::new(app, POPOVER, WebviewUrl::App("tray.html".into()))
        .title("Stack")
        .inner_size(POPOVER_W, POPOVER_H)
        .decorations(false)
        // Transparent, so the page's rounded corners show (needs tauri's macos-private-api).
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .build()?;
    let handle = app.clone();
    let w = win.clone();
    win.on_window_event(move |ev| {
        if let WindowEvent::Focused(false) = ev {
            if w.is_visible().unwrap_or(false) {
                *handle.state::<Shell>().popover_blurred.lock().unwrap() = Some(Instant::now());
                let _ = w.hide();
            }
        }
    });
    Ok(())
}

/// Click on the tray icon: hide the popover if it is up, else show it under the icon.
fn toggle_popover(app: &AppHandle, icon: tauri::Rect) {
    let Some(win) = app.get_webview_window(POPOVER) else { return };
    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
        return;
    }
    // The click that took focus away (and so closed it) is not a request to open it again.
    let closed_now = app.state::<Shell>().popover_blurred.lock().unwrap().take().is_some_and(|at| at.elapsed() < BLUR_GRACE);
    if closed_now {
        return;
    }
    let (ix, iy) = match &icon.position {
        tauri::Position::Physical(p) => (p.x as f64, p.y as f64),
        tauri::Position::Logical(p) => (p.x, p.y),
    };
    let monitor = app.monitor_from_point(ix, iy).ok().flatten().or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return };
    let s = m.scale_factor();
    let pos = icon.position.to_physical::<f64>(s);
    let size = icon.size.to_physical::<f64>(s);
    let a = m.work_area();
    let work = Rect { x: a.position.x as f64 / s, y: a.position.y as f64 / s, w: a.size.width as f64 / s, h: a.size.height as f64 / s };
    let icon = Rect { x: pos.x / s, y: pos.y / s, w: size.width / s, h: size.height / s };
    let height = win.inner_size().map(|z| z.height as f64 / win.scale_factor().unwrap_or(s)).unwrap_or(POPOVER_H);
    let f = popover_frame(icon, (POPOVER_W, height), work);
    let _ = win.set_position(tauri::LogicalPosition::new(f.x, f.y));
    let _ = win.show();
    let _ = win.set_focus();
}

/// The popover's content height (logical): the window is as tall as the content.
#[tauri::command]
pub fn tray_fit(app: AppHandle, height: f64) -> Result<(), String> {
    let win = app.get_webview_window(POPOVER).ok_or("no popover")?;
    if !height.is_finite() || height < 1.0 {
        return Err("bad height".into());
    }
    win.set_size(LogicalSize::new(POPOVER_W, height.ceil())).map_err(|e| e.to_string())
}

fn hide_popover(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(POPOVER) {
        let _ = w.hide();
    }
}

/// A task row of the popover: hide it, show the main window on that task.
#[tauri::command]
pub fn tray_select(app: AppHandle, id: String) {
    hide_popover(&app);
    show_app(&app);
    let _ = app.emit("app://select", id);
}

/// "Abrir Stack" / "Nueva tarea": hide the popover, show the main window (and open the new-task form).
#[tauri::command]
pub fn tray_open(app: AppHandle, new_task: bool) {
    hide_popover(&app);
    show_app(&app);
    if new_task {
        let _ = app.emit("app://new-task", ());
    }
}

/// Hardcoded for now: ⌃⌥⌘ + J / M / S / F.
fn setup_shortcuts(app: &AppHandle) {
    let mods = Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER;
    let keys = [Code::KeyJ, Code::KeyM, Code::KeyS, Code::KeyF];
    for code in keys {
        if let Err(e) = app.global_shortcut().register(Shortcut::new(Some(mods), code)) {
            eprintln!("global shortcut {code:?} not registered: {e}");
        }
    }
}

fn on_shortcut(app: &AppHandle, shortcut: &Shortcut) {
    match shortcut.key {
        Code::KeyJ => {
            show_app(app);
            let _ = app.emit("app://next", ());
        }
        Code::KeyM => {
            show_app(app);
            let _ = app.emit("app://manager", ());
        }
        Code::KeyS => {
            if let Some(w) = app.get_webview_window("main") {
                toggle_app(&w);
            }
        }
        // Float from anywhere; pressed again while floating and in front, it hides.
        // Float is the only always-on-top mode (window.rs), so that tells the mode.
        Code::KeyF => {
            if let Some(w) = app.get_webview_window("main") {
                let floating = w.is_always_on_top().unwrap_or(false);
                if floating && w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
                    let _ = w.hide();
                } else {
                    show_app(app);
                    let _ = app.emit("menu://mode", "float");
                }
            }
        }
        _ => {}
    }
}

pub fn global_shortcut_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                on_shortcut(app, shortcut);
            }
        })
        .build()
}

pub fn setup(app: &AppHandle) {
    if let Err(e) = setup_tray(app) {
        eprintln!("menu-bar item not created: {e}");
    }
    if let Err(e) = create_popover(app) {
        eprintln!("menu-bar popover not created: {e}");
    }
    setup_shortcuts(app);
    if let Some(w) = app.get_webview_window("main") {
        let handle = app.clone();
        w.on_window_event(move |ev| {
            if let WindowEvent::Focused(true) = ev {
                take_click(&handle);
            }
        });
    }
}

/// The app was just activated: if a notification was shown a moment ago, that was its click.
fn take_click(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let hit = shell.last_notice.lock().unwrap().take();
    if let Some((id, at)) = hit {
        if at.elapsed() <= CLICK_WINDOW {
            let _ = app.emit("app://select", id);
        }
    }
}

/// Turns the launchd agent on or off (the real `launchctl`), then refreshes the tray's check mark.
pub fn set_login(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    let home = crate::launchd::home_dir()?;
    if enabled {
        let rd = app.path().resource_dir().ok();
        let setup = crate::launchd::real_setup(rd.as_deref())?;
        crate::launchd::enable(&crate::launchd::RealRunner, &setup)?;
    } else {
        crate::launchd::disable(&crate::launchd::RealRunner, &home, crate::launchd::current_uid())?;
    }
    let model = app.state::<Shell>().last_model.lock().unwrap().clone();
    if let Some(m) = model {
        let _ = apply_tray(app, m);
    }
    let _ = app.emit("stackd://login", enabled);
    Ok(enabled)
}

fn apply_tray(app: &AppHandle, mut model: TrayModel) -> Result<(), String> {
    model.login = crate::launchd::home_dir().map(|h| crate::launchd::is_installed(&h)).unwrap_or(false);
    let last_percent = app.state::<Shell>().last_model.lock().unwrap().replace(model.clone()).map(|m| m.percent.map(f64::round));
    let last_percent = last_percent.unwrap_or(Some(f64::NAN));
    let tray = app.tray_by_id(TRAY_ID).ok_or("no menu-bar item")?;
    tray.set_title(Some(&model.title)).map_err(|e| e.to_string())?;
    if last_percent != model.percent.map(f64::round) {
        tray.set_icon(Some(ring_icon(model.percent))).map_err(|e| e.to_string())?;
        tray.set_icon_as_template(true).map_err(|e| e.to_string())?;
    }
    tray.set_menu(Some(build_menu(app, &model).map_err(|e| e.to_string())?)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_tray(app: AppHandle, model: TrayModel) -> Result<(), String> {
    apply_tray(&app, model)
}

/// Shows a notification about worktree `id`. Err(why) when the system would not take it.
#[tauri::command]
pub fn notify_show(app: AppHandle, shell: State<'_, Shell>, title: String, body: String, id: String) -> Result<(), String> {
    *shell.last_notice.lock().unwrap() = Some((id, Instant::now()));
    app.notification().builder().title(title).body(body).sound("default").show().map_err(|e| {
        let why = format!("notification not delivered: {e}");
        eprintln!("{why}");
        why
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, allow: Option<u32>) -> TrayEntry {
        TrayEntry { worktree_id: id.into(), label: format!("repo · {id}"), allow, ask: None }
    }

    #[test]
    fn allow_names_the_request_cut_to_fit() {
        let mut e = entry("a", Some(1));
        assert_eq!(allow_text(&e), "    Allow · repo · a");
        e.ask = Some("Bash: npm test".into());
        assert_eq!(allow_text(&e), "    Allow · Bash: npm test");
        e.ask = Some(format!("Bash: {}", "x".repeat(80)));
        assert!(allow_text(&e).ends_with('…'));
        assert_eq!(allow_text(&e).chars().count(), "    Allow · ".chars().count() + 60);
    }

    #[test]
    fn menu_lists_needs_with_allow_then_review_then_fixed_items() {
        let m = TrayModel { title: String::new(), percent: None, needs: vec![entry("a", Some(2)), entry("b", None)], review: vec![entry("c", None)], dnd: true, login: false };
        let rows = menu_rows(&m);
        let ids: Vec<&str> = rows.iter().filter_map(|r| match r { Row::Item { id, .. } | Row::Check { id, .. } => Some(id.as_str()), _ => None }).collect();
        assert_eq!(ids, ["go:a", "allow:2:a", "go:b", "go:c", "show", "manager", "settings", "mode:full", "mode:half", "mode:float", "dnd", "login", "quit"]);
        assert!(rows.contains(&Row::Check { id: "dnd".into(), text: "Do not disturb".into(), on: true }));
    }

    #[test]
    fn empty_menu_has_only_the_fixed_items() {
        let m = TrayModel { title: String::new(), percent: None, needs: vec![], review: vec![], dnd: false, login: false };
        assert!(!menu_rows(&m).iter().any(|r| matches!(r, Row::Header(_))));
        assert_eq!(menu_rows(&m).len(), 10);
    }

    #[test]
    fn menu_ids_round_trip_even_with_colons_in_the_worktree_id() {
        assert_eq!(parse_menu_id("allow:3:/a:b"), Some(MenuAction::Allow("/a:b".into(), 3)));
        assert_eq!(parse_menu_id("go:/a:b"), Some(MenuAction::Go("/a:b".into())));
        assert_eq!(parse_menu_id("quit"), Some(MenuAction::Quit));
        assert_eq!(parse_menu_id("settings"), Some(MenuAction::Settings));
        assert_eq!(parse_menu_id("mode:half"), Some(MenuAction::Mode("half".into())));
        assert_eq!(parse_menu_id("allow:x:y"), None);
        assert_eq!(parse_menu_id("header"), None);
    }

    fn alpha(px: &[u8], n: u32, x: u32, y: u32) -> u8 {
        px[((y * n + x) * 4 + 3) as usize]
    }

    #[test]
    fn ring_is_black_on_transparent_with_the_hole_empty() {
        let n = ICON_PX;
        let px = ring_pixels(n, None);
        assert_eq!(px.len(), (n * n * 4) as usize);
        assert!(px.chunks(4).all(|p| p[..3] == [0, 0, 0]));
        assert_eq!(alpha(&px, n, n / 2, n / 2), 0);
        assert_eq!(alpha(&px, n, 0, 0), 0);
        // On the ring at 12 o'clock.
        assert_eq!(alpha(&px, n, n / 2, (n as f64 / 2.0 - n as f64 * 0.34) as u32), 255);
    }

    #[test]
    fn ring_arc_runs_clockwise_from_the_top() {
        let n = ICON_PX;
        let r = (n as f64 * 0.34) as u32;
        let mid = n / 2;
        let px = ring_pixels(n, Some(30.0));
        let (top, right, bottom, left) = (alpha(&px, n, mid, mid - r), alpha(&px, n, mid + r, mid), alpha(&px, n, mid, mid + r), alpha(&px, n, mid - r, mid));
        // 30%: past the top and the right (25%), short of the bottom and the left.
        assert_eq!((top, right), (255, 255));
        assert!(bottom < 128 && left < 128);
        let full = ring_pixels(n, Some(100.0));
        assert_eq!(alpha(&full, n, mid - r, mid), 255);
        assert_eq!(ring_pixels(n, Some(150.0)), full);
        assert_eq!(ring_pixels(n, Some(f64::NAN)), ring_pixels(n, None));
        assert_ne!(ring_pixels(n, Some(10.0)), ring_pixels(n, Some(90.0)));
    }

    const WORK: Rect = Rect { x: 0.0, y: 25.0, w: 1440.0, h: 875.0 };

    #[test]
    fn popover_sits_centred_under_the_icon() {
        let icon = Rect { x: 1000.0, y: 0.0, w: 40.0, h: 24.0 };
        let f = popover_frame(icon, (340.0, 300.0), WORK);
        assert_eq!((f.x, f.w, f.h), (1020.0 - 170.0, 340.0, 300.0));
        assert_eq!(f.y, 28.0_f64.max(WORK.y));
    }

    #[test]
    fn popover_is_clamped_to_the_screen() {
        let right = popover_frame(Rect { x: 1420.0, y: 0.0, w: 20.0, h: 24.0 }, (340.0, 300.0), WORK);
        assert_eq!(right.x, 1440.0 - 340.0);
        let left = popover_frame(Rect { x: 0.0, y: 0.0, w: 20.0, h: 24.0 }, (340.0, 300.0), WORK);
        assert_eq!(left.x, 0.0);
        let tall = popover_frame(Rect { x: 700.0, y: 0.0, w: 20.0, h: 24.0 }, (340.0, 2000.0), WORK);
        assert_eq!((tall.y, tall.h), (WORK.y, WORK.h));
    }
}
