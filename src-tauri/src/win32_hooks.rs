use crate::config::{ExceptionsOptions, HotKeysOptions};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ImageBuffer, ImageEncoder, ImageFormat, Rgba};
use serde::{Deserialize, Serialize};
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "windows")]
use std::sync::atomic::AtomicU32;
use std::sync::{Arc, Mutex, RwLock};
#[cfg(target_os = "windows")]
use std::thread;
use std::time::{Duration, Instant};
#[cfg(target_os = "windows")]
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
#[cfg(target_os = "windows")]
use windows_sys::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC,
    DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, GetMonitorInfoW,
    MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint, ReleaseDC, SRCCOPY, SelectObject,
};
#[cfg(target_os = "windows")]
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber, OpenClipboard,
    SetClipboardData,
};
#[cfg(target_os = "windows")]
use windows_sys::Win32::System::Memory::{
    GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock,
};
#[cfg(target_os = "windows")]
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId, OpenProcess,
    PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetDoubleClickTime, GetKeyNameTextW, INPUT, INPUT_0, INPUT_KEYBOARD,
    KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC, MapVirtualKeyW, SendInput,
    SetActiveWindow, VK_CONTROL, VK_INSERT, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU,
    VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_SHIFT,
};
#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, CallNextHookEx, DispatchMessageW, GA_ROOT, GetAncestor, GetClassNameW,
    GetCursorPos, GetForegroundWindow, GetMessageW, GetSystemMetrics, GetWindowTextW,
    GetWindowThreadProcessId, HHOOK, IsIconic, KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT,
    PostThreadMessageW, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN, SPI_GETWORKAREA, SW_RESTORE, SW_SHOW, SetForegroundWindow,
    SetWindowDisplayAffinity, SetWindowsHookExW, ShowWindow, SystemParametersInfoW,
    TranslateMessage, UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_KEYUP,
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP, WindowFromPoint,
};

#[cfg(target_os = "windows")]
const WDA_NONE: u32 = 0x00000000;
#[cfg(target_os = "windows")]
const WDA_EXCLUDEFROMCAPTURE: u32 = 0x00000011;
#[cfg(target_os = "windows")]
const CF_DIB_ID: u32 = 8;
#[cfg(target_os = "windows")]
const CF_UNICODETEXT_ID: u32 = 13;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HotkeySpec {
    pub raw: u32,
    pub alt: bool,
    pub ctrl: bool,
    pub shift: bool,
    pub win: bool,
    pub double_tap: bool,
    pub vk: u8,
}

impl HotkeySpec {
    pub fn from_u32(raw: u32) -> Self {
        if raw == 0 || (raw & 0x0FFF) == 0 {
            return Self {
                raw: 0,
                alt: false,
                ctrl: false,
                shift: false,
                win: false,
                double_tap: false,
                vk: 0,
            };
        }
        let vk = (raw & 0xFF) as u8;
        let mods = ((raw >> 8) & 0x0F) as u8;
        let double_tap = (raw & 0x8000) != 0;
        Self {
            raw,
            alt: (mods & 0x01) != 0,
            ctrl: (mods & 0x02) != 0,
            shift: (mods & 0x04) != 0,
            win: (mods & 0x08) != 0,
            double_tap,
            vk,
        }
    }

    pub fn to_u32(alt: bool, ctrl: bool, shift: bool, win: bool, double_tap: bool, vk: u8) -> u32 {
        let key_byte = if is_mod_vk(vk as u32) { 0 } else { vk };
        let has_mod = alt || ctrl || shift || win;
        if key_byte == 0 && !(double_tap && has_mod) {
            return 0;
        }
        let mut mods = 0u32;
        if alt {
            mods |= 0x01;
        }
        if ctrl {
            mods |= 0x02;
        }
        if shift {
            mods |= 0x04;
        }
        if win {
            mods |= 0x08;
        }
        if double_tap {
            mods |= 0x80;
        }
        (mods << 8) | (key_byte as u32)
    }

    pub fn display_string(&self) -> String {
        if self.raw == 0 || (self.raw & 0x0FFF) == 0 {
            return String::new();
        }
        let mut parts: Vec<String> = Vec::new();
        if self.ctrl {
            let name = vk_to_win32_name(0x11);
            parts.push(if name.is_empty() { "Ctrl".into() } else { name });
        }
        if self.shift {
            let name = vk_to_win32_name(0x10);
            parts.push(if name.is_empty() { "Shift".into() } else { name });
        }
        if self.alt {
            let name = vk_to_win32_name(0x12);
            parts.push(if name.is_empty() { "Alt".into() } else { name });
        }
        if self.win {
            #[cfg(target_os = "macos")]
            parts.push("Cmd".into());
            #[cfg(target_os = "windows")]
            parts.push("Win".into());
            #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
            parts.push("Super".into());
        }
        if self.vk != 0 {
            parts.push(vk_to_win32_name(self.vk));
        }
        let joined = parts.join(" + ");
        if joined.is_empty() {
            return String::new();
        }
        if self.double_tap {
            format!("Double {joined}")
        } else {
            joined
        }
    }
}

#[cfg(target_os = "windows")]
pub fn vk_to_win32_name(vk: u8) -> String {
    if vk == 0 {
        return String::new();
    }
    let mut scan: u32 = if vk == 0x13 {
        0x45
    } else {
        unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) }
    };
    if scan != 0 {
        if matches!(vk, 0x21..=0x28 | 0x2C..=0x2E | 0x6F | 0x90) {
            scan |= 0x100;
        }
        let mut buf = [0u16; 260];
        let len = unsafe { GetKeyNameTextW((scan << 16) as i32, buf.as_mut_ptr(), buf.len() as i32) };
        if len > 0 {
            let text = String::from_utf16_lossy(&buf[..len as usize]);
            if !text.trim().is_empty() {
                return text;
            }
        }
    }
    vk_to_name(vk)
}

#[cfg(not(target_os = "windows"))]
pub fn vk_to_win32_name(vk: u8) -> String {
    if vk == 0 {
        return String::new();
    }
    vk_to_name(vk)
}

pub fn vk_to_name(vk: u8) -> String {
    match vk {
        0x08 => "Backspace".into(),
        0x09 => "Tab".into(),
        0x0D => "Enter".into(),
        0x10 => "Shift".into(),
        0x11 => "Ctrl".into(),
        0x12 => "Alt".into(),
        0x13 => "Pause".into(),
        0x14 => "Caps Lock".into(),
        0x1B => "Esc".into(),
        0x20 => "Space".into(),
        0x21 => "Page Up".into(),
        0x22 => "Page Down".into(),
        0x23 => "End".into(),
        0x24 => "Home".into(),
        0x25 => "Left".into(),
        0x26 => "Up".into(),
        0x27 => "Right".into(),
        0x28 => "Down".into(),
        0x2C => "Print Screen".into(),
        0x2D => "Insert".into(),
        0x2E => "Delete".into(),
        0x30..=0x39 | 0x41..=0x5A => (vk as char).to_string(),
        0x60..=0x69 => format!("Num {}", vk - 0x60),
        0x6A => "Num *".into(),
        0x6B => "Num +".into(),
        0x6D => "Num -".into(),
        0x6E => "Num .".into(),
        0x6F => "Num /".into(),
        0x70..=0x87 => format!("F{}", vk - 0x6F),
        0x90 => "Num Lock".into(),
        0x91 => "Scroll Lock".into(),
        0xBA => ";".into(),
        0xBB => "=".into(),
        0xBC => ",".into(),
        0xBD => "-".into(),
        0xBE => ".".into(),
        0xBF => "/".into(),
        0xC0 => "`".into(),
        0xC1 => "ABNT C1".into(),
        0xDB => "[".into(),
        0xDC => "\\".into(),
        0xDD => "]".into(),
        0xDE => "'".into(),
        0xE2 => "OEM 102".into(),
        _ => format!("0x{:02X}", vk),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowInspectInfo {
    pub executable: String,
    pub class_name: String,
    #[serde(default)]
    pub window_title: String,
    pub allowed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PopupTriggerKind {
    HotkeyCtrlCC,
    MouseSelection,
}

fn normalize_exe_basename(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.rsplit(['\\', '/']).next().unwrap_or(trimmed).trim()
}

fn strip_exe_ext(name: &str) -> &str {
    let bytes = name.as_bytes();
    if bytes.len() > 4 && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b".exe") {
        &name[..name.len() - 4]
    } else {
        name
    }
}

fn exe_rule_matches(rule_exe: &str, candidate_exe: &str) -> bool {
    let r = normalize_exe_basename(rule_exe);
    if r.is_empty() {
        return true;
    }
    let c = normalize_exe_basename(candidate_exe);
    if c.is_empty() {
        return false;
    }
    r.eq_ignore_ascii_case(c) || strip_exe_ext(r).eq_ignore_ascii_case(strip_exe_ext(c))
}

pub fn is_window_allowed_by_exceptions(
    exe: &str,
    class_name: &str,
    exceptions: &ExceptionsOptions,
) -> bool {
    let matches_any = |list: &[(String, String)]| {
        list.iter().any(|(rule_exe, rule_cls)| {
            let re = rule_exe.trim();
            let rc = rule_cls.trim();
            if re.is_empty() && rc.is_empty() {
                return false;
            }
            let exe_ok = re.is_empty() || exe_rule_matches(re, exe);
            let cls_ok = rc.is_empty() || rc.eq_ignore_ascii_case(class_name.trim());
            exe_ok && cls_ok
        })
    };

    if exceptions.disabled_mode {
        !matches_any(&exceptions.disabled)
    } else {
        matches_any(&exceptions.enabled)
    }
}

pub fn is_trigger_allowed_by_exceptions(
    exe: &str,
    class_name: &str,
    exceptions: &ExceptionsOptions,
    trigger: PopupTriggerKind,
) -> bool {
    let trigger_blocked = match trigger {
        PopupTriggerKind::HotkeyCtrlCC => exceptions.block_ctrl_cc,
        PopupTriggerKind::MouseSelection => exceptions.block_mouse_selection,
    };
    if !trigger_blocked {
        return true;
    }
    is_window_allowed_by_exceptions(exe, class_name, exceptions)
}

#[cfg(target_os = "windows")]
fn query_hwnd_exe_and_class(hwnd: HWND) -> (String, String, u32) {
    if hwnd.is_null() {
        return (String::new(), String::new(), 0);
    }
    unsafe {
        let mut class_buf = [0u16; 256];
        let clen = GetClassNameW(hwnd, class_buf.as_mut_ptr(), class_buf.len() as i32);
        let class_name = if clen > 0 {
            String::from_utf16_lossy(&class_buf[..clen as usize])
        } else {
            String::new()
        };

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let mut exe_name = String::new();
        if pid != 0 {
            let proc_handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if !proc_handle.is_null() {
                let mut path_buf = [0u16; 512];
                let mut sz = path_buf.len() as u32;
                if QueryFullProcessImageNameW(proc_handle, 0, path_buf.as_mut_ptr(), &mut sz) != 0
                    && sz > 0
                {
                    let full = String::from_utf16_lossy(&path_buf[..sz as usize]);
                    if let Some(base) = full.rsplit(['\\', '/']).next() {
                        exe_name = base.to_string();
                    }
                }
                CloseHandle(proc_handle);
            }
        }
        (exe_name, class_name, pid)
    }
}

#[cfg(target_os = "windows")]
fn query_hwnd_title(hwnd: HWND) -> String {
    if hwnd.is_null() {
        return String::new();
    }
    unsafe {
        let mut title_buf = [0u16; 256];
        let len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
        if len > 0 {
            String::from_utf16_lossy(&title_buf[..len as usize])
        } else {
            String::new()
        }
    }
}

#[cfg(target_os = "windows")]
pub fn get_foreground_window_info(exceptions: &ExceptionsOptions) -> WindowInspectInfo {
    unsafe {
        let hwnd = GetForegroundWindow();
        let (exe, class_name, _) = query_hwnd_exe_and_class(hwnd);
        let window_title = query_hwnd_title(hwnd);
        let allowed = is_window_allowed_by_exceptions(&exe, &class_name, exceptions);
        WindowInspectInfo {
            executable: exe,
            class_name,
            window_title,
            allowed,
        }
    }
}

#[cfg(target_os = "windows")]
pub fn get_window_at_cursor_info(exceptions: &ExceptionsOptions) -> WindowInspectInfo {
    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pt);
        let hwnd = WindowFromPoint(pt);
        let root = GetAncestor(hwnd, GA_ROOT);
        let target = if root.is_null() { hwnd } else { root };
        let (exe, cls_control, _) = query_hwnd_exe_and_class(hwnd);
        let (root_exe, root_cls, _) = query_hwnd_exe_and_class(target);
        let final_exe = if exe.is_empty() { root_exe } else { exe };
        let final_cls = if cls_control.is_empty() {
            root_cls
        } else {
            cls_control
        };
        let window_title = query_hwnd_title(target);
        let allowed = is_window_allowed_by_exceptions(&final_exe, &final_cls, exceptions);
        WindowInspectInfo {
            executable: final_exe,
            class_name: final_cls,
            window_title,
            allowed,
        }
    }
}

#[cfg(target_os = "windows")]
pub fn get_cursor_position() -> (i32, i32) {
    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pt);
        (pt.x, pt.y)
    }
}

#[cfg(target_os = "windows")]
pub fn get_work_area_rect() -> (i32, i32, i32, i32) {
    let mut rc = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let ok = unsafe { SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut rc as *mut RECT as *mut _, 0) };
    if ok == 0 || rc.right <= rc.left || rc.bottom <= rc.top {
        return get_virtual_screen_rect();
    }
    (rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top)
}

#[cfg(target_os = "windows")]
pub fn get_monitor_work_area_at(x: i32, y: i32) -> (i32, i32, i32, i32) {
    unsafe {
        let hmon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return get_work_area_rect();
        }
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            rcWork: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            dwFlags: 0,
        };
        if GetMonitorInfoW(hmon, &mut info as *mut MONITORINFO) == 0 {
            return get_work_area_rect();
        }
        let rc = info.rcWork;
        if rc.right <= rc.left || rc.bottom <= rc.top {
            return get_work_area_rect();
        }
        (rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top)
    }
}

#[cfg(target_os = "windows")]
pub fn get_virtual_screen_rect() -> (i32, i32, i32, i32) {
    unsafe {
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        (x, y, w.max(1), h.max(1))
    }
}

#[cfg(target_os = "windows")]
fn open_clipboard_retry() -> bool {
    for _ in 0..10 {
        if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
            return true;
        }
        thread::sleep(Duration::from_millis(5));
    }
    false
}

#[cfg(target_os = "windows")]
pub fn get_clipboard_text() -> Option<String> {
    unsafe {
        if !open_clipboard_retry() {
            return None;
        }
        let mut result = None;
        let handle = GetClipboardData(CF_UNICODETEXT_ID);
        if !handle.is_null() {
            let ptr = GlobalLock(handle) as *const u16;
            if !ptr.is_null() {
                let mut len = 0usize;
                while *ptr.add(len) != 0 {
                    len += 1;
                }
                let slice = std::slice::from_raw_parts(ptr, len);
                result = Some(String::from_utf16_lossy(slice));
                GlobalUnlock(handle);
            }
        }
        CloseClipboard();
        result
    }
}

#[cfg(target_os = "windows")]
pub fn set_clipboard_text(text: &str) -> bool {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let byte_len = wide.len() * 2;
    unsafe {
        if !open_clipboard_retry() {
            return false;
        }
        EmptyClipboard();
        let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len);
        if hmem.is_null() {
            CloseClipboard();
            return false;
        }
        let ptr = GlobalLock(hmem) as *mut u16;
        if ptr.is_null() {
            CloseClipboard();
            return false;
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        GlobalUnlock(hmem);
        let ok = !SetClipboardData(CF_UNICODETEXT_ID, hmem).is_null();
        CloseClipboard();
        ok
    }
}

#[cfg(target_os = "windows")]
fn make_key_input(vk: u16, key_up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if key_up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

#[cfg(target_os = "windows")]
fn send_ctrl_combo(vk: u16) {
    let ctrl_down = unsafe { (GetAsyncKeyState(VK_CONTROL as i32) as u16 & 0x8000) != 0 };
    let mut inputs: Vec<INPUT> = Vec::with_capacity(4);
    if !ctrl_down {
        inputs.push(make_key_input(VK_CONTROL, false));
    }
    inputs.push(make_key_input(vk, false));
    inputs.push(make_key_input(vk, true));
    if !ctrl_down {
        inputs.push(make_key_input(VK_CONTROL, true));
    }
    unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        );
    }
}

#[cfg(target_os = "windows")]
fn release_stuck_modifiers() {
    let mut inputs: Vec<INPUT> = Vec::new();
    unsafe {
        for vk in [VK_SHIFT, VK_LSHIFT, VK_RSHIFT, VK_MENU, VK_LMENU, VK_RMENU, VK_LWIN, VK_RWIN] {
            if (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 {
                inputs.push(make_key_input(vk, true));
            }
        }
        if !inputs.is_empty() {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }
    }
}

#[cfg(target_os = "windows")]
pub fn send_unicode_text(text: &str) {
    let mut inputs = Vec::with_capacity(text.len() * 2);
    for unit in text.encode_utf16() {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: 0,
                    wScan: unit,
                    dwFlags: KEYEVENTF_UNICODE,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        });
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: 0,
                    wScan: unit,
                    dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        });
    }
    if !inputs.is_empty() {
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }
    }
}

#[cfg(target_os = "windows")]
pub fn capture_selected_text(copy_action: i32) -> Option<String> {
    for _ in 0..12 {
        let (alt, _ctrl, shift, win) = current_modifiers();
        if !(alt || shift || win) {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    release_stuck_modifiers();

    let prev = get_clipboard_text();
    let seq_before = unsafe { GetClipboardSequenceNumber() };

    if copy_action == 1 {
        send_ctrl_combo(VK_INSERT);
    } else {
        send_ctrl_combo(b'C' as u16);
    }

    let mut captured = None;
    for _ in 0..12 {
        thread::sleep(Duration::from_millis(25));
        let seq_now = unsafe { GetClipboardSequenceNumber() };
        if seq_now != seq_before {
            if let Some(txt) = get_clipboard_text() {
                if !txt.is_empty() {
                    captured = Some(txt);
                    break;
                }
            }
        }
    }

    if captured.is_some() {
        if let Some(old) = prev {
            let _ = set_clipboard_text(&old);
        }
    }
    captured
}

#[cfg(target_os = "windows")]
pub fn replace_selected_text_with_options(
    new_text: &str,
    preserve_clipboard: bool,
    restore_delay_ms: u64,
) -> bool {
    release_stuck_modifiers();
    let prev = if preserve_clipboard {
        get_clipboard_text()
    } else {
        None
    };

    if !set_clipboard_text(new_text) {
        return false;
    }

    let seq_after_write = unsafe { GetClipboardSequenceNumber() };
    thread::sleep(Duration::from_millis(30));
    send_ctrl_combo(b'V' as u16);

    let mut restored = false;
    if preserve_clipboard {
        if let Some(old) = prev {
            if old != new_text {
                let wait_ms = restore_delay_ms.clamp(50, 800);
                thread::sleep(Duration::from_millis(wait_ms));
                let seq_now = unsafe { GetClipboardSequenceNumber() };
                if seq_now == seq_after_write {
                    restored = set_clipboard_text(&old);
                }
            }
        }
    }
    restored
}

#[cfg(target_os = "windows")]
pub fn replace_selected_text(new_text: &str) {
    let _ = replace_selected_text_with_options(new_text, true, 150);
}

#[cfg(target_os = "windows")]
pub fn open_url_with_browser(url: &str, browser_id: &str) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if !(url.starts_with("http://") || url.starts_with("https://")) || url.contains('"') {
        return;
    }
    let exe = match browser_id {
        "chrome" => "chrome ",
        "firefox" => "firefox ",
        "edge" => "msedge ",
        _ => "",
    };
    let _ = std::process::Command::new("cmd")
        .raw_arg(format!("/C start \"\" {exe}\"{url}\""))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

#[cfg(target_os = "windows")]
pub fn bring_window_to_foreground(hwnd_raw: isize) {
    let hwnd = hwnd_raw as HWND;
    if hwnd.is_null() {
        return;
    }
    unsafe {
        let fg = GetForegroundWindow();
        let fg_tid = if !fg.is_null() {
            GetWindowThreadProcessId(fg, std::ptr::null_mut())
        } else {
            0
        };
        let target_tid = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());
        let cur_tid = GetCurrentThreadId();
        let attached_cur =
            fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, 1) != 0;
        let attached_target = fg_tid != 0
            && target_tid != 0
            && target_tid != fg_tid
            && target_tid != cur_tid
            && AttachThreadInput(target_tid, fg_tid, 1) != 0;
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        } else {
            ShowWindow(hwnd, SW_SHOW);
        }
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        SetActiveWindow(hwnd);
        if attached_target {
            AttachThreadInput(target_tid, fg_tid, 0);
        }
        if attached_cur {
            AttachThreadInput(cur_tid, fg_tid, 0);
        }
    }
}

#[cfg(target_os = "windows")]
pub fn set_window_exclude_from_capture(hwnd_raw: isize, exclude: bool) -> bool {
    if hwnd_raw == 0 {
        return false;
    }
    let hwnd = hwnd_raw as HWND;
    let affinity = if exclude {
        WDA_EXCLUDEFROMCAPTURE
    } else {
        WDA_NONE
    };
    unsafe { SetWindowDisplayAffinity(hwnd, affinity) != 0 }
}

#[cfg(target_os = "windows")]
pub fn is_foreground_desktop_or_own() -> (bool, bool) {
    let own_pid = HOOK_STATE
        .read()
        .map(|g| g.own_pid)
        .unwrap_or_else(|_| unsafe { GetCurrentProcessId() });
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() {
            return (false, false);
        }
        let (_, cls, pid) = query_hwnd_exe_and_class(fg);
        let is_own = pid == own_pid;
        let is_desktop =
            cls.eq_ignore_ascii_case("Progman") || cls.eq_ignore_ascii_case("WorkerW");
        (is_own, is_desktop)
    }
}

#[cfg(target_os = "windows")]
fn is_foreground_own_process(own_pid: u32) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() {
            return false;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(fg, &mut pid);
        pid == own_pid
    }
}

#[cfg(target_os = "windows")]
pub fn capture_screen_region_rgba(x: i32, y: i32, w: i32, h: i32) -> Result<Vec<u8>, String> {
    if w <= 0 || h <= 0 {
        return Err("Capture region must have positive width and height".into());
    }
    unsafe {
        let hdc_screen = GetDC(std::ptr::null_mut());
        if hdc_screen.is_null() {
            return Err("GetDC(0) failed".into());
        }
        let hdc_mem = CreateCompatibleDC(hdc_screen);
        let hbm = CreateCompatibleBitmap(hdc_screen, w, h);
        let old = SelectObject(hdc_mem, hbm);

        let ok = BitBlt(hdc_mem, 0, 0, w, h, hdc_screen, x, y, SRCCOPY);
        if ok == 0 {
            SelectObject(hdc_mem, old);
            DeleteObject(hbm);
            DeleteDC(hdc_mem);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
            return Err("BitBlt failed".into());
        }

        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [std::mem::zeroed()],
        };

        let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];
        GetDIBits(
            hdc_mem,
            hbm,
            0,
            h as u32,
            bgra.as_mut_ptr() as *mut _,
            &mut bi,
            DIB_RGB_COLORS,
        );

        SelectObject(hdc_mem, old);
        DeleteObject(hbm);
        DeleteDC(hdc_mem);
        ReleaseDC(std::ptr::null_mut(), hdc_screen);

        for px in bgra.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }
        Ok(bgra)
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_foreground_window_info(_exceptions: &ExceptionsOptions) -> WindowInspectInfo {
    WindowInspectInfo {
        executable: String::new(),
        class_name: String::new(),
        window_title: String::new(),
        allowed: true,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_window_at_cursor_info(_exceptions: &ExceptionsOptions) -> WindowInspectInfo {
    WindowInspectInfo {
        executable: String::new(),
        class_name: String::new(),
        window_title: String::new(),
        allowed: true,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_cursor_position() -> (i32, i32) {
    (240, 180)
}

#[cfg(not(target_os = "windows"))]
pub fn get_work_area_rect() -> (i32, i32, i32, i32) {
    (0, 0, 1920, 1080)
}

#[cfg(not(target_os = "windows"))]
pub fn get_monitor_work_area_at(_x: i32, _y: i32) -> (i32, i32, i32, i32) {
    get_work_area_rect()
}

#[cfg(not(target_os = "windows"))]
pub fn get_virtual_screen_rect() -> (i32, i32, i32, i32) {
    (0, 0, 1920, 1080)
}

#[cfg(not(target_os = "windows"))]
pub fn get_clipboard_text() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("pbpaste").output().ok()?;
        if out.status.success() {
            return Some(String::from_utf8_lossy(&out.stdout).to_string());
        }
        None
    }
    #[cfg(not(target_os = "macos"))]
    {
        for (bin, args) in [
            ("wl-paste", vec!["--no-newline"]),
            ("xclip", vec!["-selection", "clipboard", "-o"]),
            ("xsel", vec!["--clipboard", "--output"]),
        ] {
            if let Ok(out) = std::process::Command::new(bin).args(&args).output() {
                if out.status.success() {
                    return Some(String::from_utf8_lossy(&out.stdout).to_string());
                }
            }
        }
        None
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_clipboard_text(text: &str) -> bool {
    use std::io::Write;
    use std::process::Stdio;
    #[cfg(target_os = "macos")]
    let candidates: &[(&str, &[&str])] = &[("pbcopy", &[])];
    #[cfg(not(target_os = "macos"))]
    let candidates: &[(&str, &[&str])] = &[
        ("wl-copy", &[]),
        ("xclip", &["-selection", "clipboard"]),
        ("xsel", &["--clipboard", "--input"]),
    ];

    for (bin, args) in candidates {
        if let Ok(mut child) = std::process::Command::new(bin)
            .args(*args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            if let Ok(st) = child.wait() {
                if st.success() {
                    return true;
                }
            }
        }
    }
    false
}

#[cfg(not(target_os = "windows"))]
pub fn send_unicode_text(_text: &str) {}

#[cfg(not(target_os = "windows"))]
pub fn capture_selected_text(_copy_action: i32) -> Option<String> {
    get_clipboard_text()
}

#[cfg(not(target_os = "windows"))]
pub fn replace_selected_text_with_options(
    new_text: &str,
    preserve_clipboard: bool,
    _restore_delay_ms: u64,
) -> bool {
    let prev = if preserve_clipboard {
        get_clipboard_text()
    } else {
        None
    };
    let wrote = set_clipboard_text(new_text);
    if !wrote {
        return false;
    }
    if preserve_clipboard {
        if let Some(old) = prev {
            if old != new_text {
                return set_clipboard_text(&old);
            }
        }
    }
    false
}

#[cfg(not(target_os = "windows"))]
pub fn replace_selected_text(new_text: &str) {
    let _ = replace_selected_text_with_options(new_text, true, 150);
}

#[cfg(not(target_os = "windows"))]
pub fn open_url_with_browser(url: &str, browser_id: &str) {
    if !(url.starts_with("http://") || url.starts_with("https://"))
        || url.contains('"')
        || url.chars().any(|c| c.is_control())
    {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        match browser_id {
            "chrome" => {
                cmd.args(["-a", "Google Chrome"]);
            }
            "firefox" => {
                cmd.args(["-a", "Firefox"]);
            }
            "edge" => {
                cmd.args(["-a", "Microsoft Edge"]);
            }
            _ => {}
        }
        let _ = cmd.arg(url).spawn();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let bin = match browser_id {
            "chrome" => "google-chrome",
            "firefox" => "firefox",
            "edge" => "microsoft-edge",
            _ => "xdg-open",
        };
        if std::process::Command::new(bin).arg(url).spawn().is_err() && bin != "xdg-open" {
            let _ = std::process::Command::new("xdg-open").arg(url).spawn();
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn bring_window_to_foreground(_hwnd_raw: isize) {}

#[cfg(not(target_os = "windows"))]
pub fn set_window_exclude_from_capture(_hwnd_raw: isize, _exclude: bool) -> bool {
    false
}

#[cfg(not(target_os = "windows"))]
pub fn is_foreground_desktop_or_own() -> (bool, bool) {
    (false, false)
}

#[cfg(not(target_os = "windows"))]
pub fn capture_screen_region_rgba(x: i32, y: i32, w: i32, h: i32) -> Result<Vec<u8>, String> {
    let (rgba, _png, _vx, _vy, full_w, full_h) = capture_virtual_screen_raw()?;
    let (cropped, _cpng, _cw, _ch) = crop_rgba_to_png(&rgba, full_w, full_h, x, y, w, h)?;
    Ok(cropped)
}

pub fn encode_rgba_to_fast_png(rgba: &[u8], w: u32, h: u32) -> Result<Vec<u8>, String> {
    let mut png_bytes = Vec::new();
    let encoder = PngEncoder::new_with_quality(&mut png_bytes, CompressionType::Fast, FilterType::NoFilter);
    encoder
        .write_image(rgba, w, h, image::ExtendedColorType::Rgba8)
        .map_err(|e| e.to_string())?;
    Ok(png_bytes)
}

pub fn encode_rgba_to_fast_jpeg(
    rgba: &[u8],
    w: u32,
    h: u32,
    quality: u8,
) -> Result<Vec<u8>, String> {
    let pixel_count = (w as usize).saturating_mul(h as usize);
    let mut rgb = Vec::with_capacity(pixel_count.saturating_mul(3));
    for px in rgba.chunks_exact(4) {
        rgb.push(px[0]);
        rgb.push(px[1]);
        rgb.push(px[2]);
    }
    let mut out = Vec::with_capacity(pixel_count / 4);
    let encoder = JpegEncoder::new_with_quality(&mut out, quality);
    encoder
        .write_image(&rgb, w, h, image::ExtendedColorType::Rgb8)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

pub fn encode_rgba_for_extension(
    rgba: &[u8],
    w: u32,
    h: u32,
    ext_lower: &str,
) -> Result<Vec<u8>, String> {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(w, h, rgba.to_vec())
        .ok_or_else(|| "Failed building image buffer".to_string())?;
    let mut out = Vec::new();
    match ext_lower {
        "jpg" | "jpeg" => {
            let rgb = image::DynamicImage::ImageRgba8(img).into_rgb8();
            rgb.write_to(&mut Cursor::new(&mut out), ImageFormat::Jpeg)
                .map_err(|e| e.to_string())?;
        }
        "bmp" => {
            img.write_to(&mut Cursor::new(&mut out), ImageFormat::Bmp)
                .map_err(|e| e.to_string())?;
        }
        _ => return encode_rgba_to_fast_png(rgba, w, h),
    }
    Ok(out)
}

pub fn capture_screen_region_png(x: i32, y: i32, w: i32, h: i32) -> Result<Vec<u8>, String> {
    let rgba = capture_screen_region_rgba(x, y, w, h)?;
    encode_rgba_to_fast_png(&rgba, w as u32, h as u32)
}

#[cfg(target_os = "windows")]
pub fn capture_virtual_screen_raw() -> Result<(Vec<u8>, Vec<u8>, i32, i32, i32, i32), String> {
    let (x, y, w, h) = get_virtual_screen_rect();
    let rgba = capture_screen_region_rgba(x, y, w, h)?;
    let png = encode_rgba_to_fast_png(&rgba, w as u32, h as u32)?;
    Ok((rgba, png, x, y, w, h))
}

#[cfg(not(target_os = "windows"))]
pub fn capture_virtual_screen_raw() -> Result<(Vec<u8>, Vec<u8>, i32, i32, i32, i32), String> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!(
        "hibi_screen_{}_{}.png",
        std::process::id(),
        nanos
    ));
    #[cfg(target_os = "macos")]
    let ok = std::process::Command::new("screencapture")
        .args(["-x"])
        .arg(&tmp)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    #[cfg(not(target_os = "macos"))]
    let ok = {
        let mut captured = false;
        for (bin, args) in [
            ("grim", vec![tmp.to_string_lossy().to_string()]),
            ("scrot", vec![tmp.to_string_lossy().to_string()]),
            (
                "import",
                vec![
                    "-window".to_string(),
                    "root".to_string(),
                    tmp.to_string_lossy().to_string(),
                ],
            ),
        ] {
            if let Ok(st) = std::process::Command::new(bin).args(&args).status() {
                if st.success() && tmp.exists() {
                    captured = true;
                    break;
                }
            }
        }
        captured
    };

    if !ok || !tmp.exists() {
        let _ = std::fs::remove_file(&tmp);
        return Err("No native screenshot tool available (screencapture/grim/scrot).".into());
    }
    let png_bytes = std::fs::read(&tmp).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&tmp);
    let dyn_img = image::load_from_memory(&png_bytes).map_err(|e| e.to_string())?;
    let rgba_img = dyn_img.to_rgba8();
    let (w, h) = rgba_img.dimensions();
    Ok((rgba_img.into_raw(), png_bytes, 0, 0, w as i32, h as i32))
}

#[cfg(target_os = "windows")]
pub fn capture_virtual_screen_fast() -> Result<(Vec<u8>, Vec<u8>, String, i32, i32, i32, i32), String> {
    let (x, y, w, h) = get_virtual_screen_rect();
    let rgba = capture_screen_region_rgba(x, y, w, h)?;
    let preview = encode_rgba_to_fast_jpeg(&rgba, w as u32, h as u32, 88)?;
    Ok((rgba, preview, "image/jpeg".to_string(), x, y, w, h))
}

#[cfg(not(target_os = "windows"))]
pub fn capture_virtual_screen_fast() -> Result<(Vec<u8>, Vec<u8>, String, i32, i32, i32, i32), String> {
    let (rgba, png_bytes, x, y, w, h) = capture_virtual_screen_raw()?;
    Ok((rgba, png_bytes, "image/png".to_string(), x, y, w, h))
}

pub fn capture_virtual_screen_png() -> Result<(Vec<u8>, i32, i32, i32, i32), String> {
    let (_rgba, png, x, y, w, h) = capture_virtual_screen_raw()?;
    Ok((png, x, y, w, h))
}

pub fn crop_rgba_to_png(
    rgba: &[u8],
    full_w: i32,
    full_h: i32,
    rx: i32,
    ry: i32,
    rw: i32,
    rh: i32,
) -> Result<(Vec<u8>, Vec<u8>, u32, u32), String> {
    if full_w <= 0 || full_h <= 0 {
        return Err("Source capture has invalid dimensions".into());
    }
    let expected = (full_w as usize) * (full_h as usize) * 4;
    if rgba.len() < expected {
        return Err("Source capture buffer too small".into());
    }
    let x0 = rx.clamp(0, full_w);
    let y0 = ry.clamp(0, full_h);
    let x1 = (rx.saturating_add(rw)).clamp(x0, full_w);
    let y1 = (ry.saturating_add(rh)).clamp(y0, full_h);
    let cw = (x1 - x0) as usize;
    let ch = (y1 - y0) as usize;
    if cw == 0 || ch == 0 {
        return Err("Capture region must have positive width and height".into());
    }

    let stride = (full_w as usize) * 4;
    let row_bytes = cw * 4;
    let mut cropped = vec![0u8; row_bytes * ch];
    for row in 0..ch {
        let src_start = ((y0 as usize) + row) * stride + (x0 as usize) * 4;
        let dst_start = row * row_bytes;
        cropped[dst_start..dst_start + row_bytes]
            .copy_from_slice(&rgba[src_start..src_start + row_bytes]);
    }
    let png = encode_rgba_to_fast_png(&cropped, cw as u32, ch as u32)?;
    Ok((cropped, png, cw as u32, ch as u32))
}

#[cfg(target_os = "windows")]
pub fn set_clipboard_image_rgba(rgba: &[u8], width: u32, height: u32) -> bool {
    if width == 0 || height == 0 {
        return false;
    }
    let w = width as usize;
    let h = height as usize;
    if rgba.len() < w * h * 4 {
        return false;
    }
    let hdr_size = std::mem::size_of::<BITMAPINFOHEADER>();
    let px_size = w * h * 4;
    let total = hdr_size + px_size;

    let bi = BITMAPINFOHEADER {
        biSize: hdr_size as u32,
        biWidth: width as i32,
        biHeight: height as i32,
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB,
        biSizeImage: px_size as u32,
        biXPelsPerMeter: 0,
        biYPelsPerMeter: 0,
        biClrUsed: 0,
        biClrImportant: 0,
    };

    unsafe {
        if !open_clipboard_retry() {
            return false;
        }
        EmptyClipboard();
        let hmem = GlobalAlloc(GMEM_MOVEABLE, total);
        if hmem.is_null() {
            CloseClipboard();
            return false;
        }
        let ptr = GlobalLock(hmem) as *mut u8;
        if ptr.is_null() {
            CloseClipboard();
            return false;
        }
        std::ptr::copy_nonoverlapping(&bi as *const BITMAPINFOHEADER as *const u8, ptr, hdr_size);
        let dst = std::slice::from_raw_parts_mut(ptr.add(hdr_size), px_size);
        let row_bytes = w * 4;
        for y in 0..h {
            let src_row = &rgba[(h - 1 - y) * row_bytes..(h - y) * row_bytes];
            let dst_row = &mut dst[y * row_bytes..(y + 1) * row_bytes];
            for (s, d) in src_row.chunks_exact(4).zip(dst_row.chunks_exact_mut(4)) {
                d[0] = s[2];
                d[1] = s[1];
                d[2] = s[0];
                d[3] = 255;
            }
        }
        GlobalUnlock(hmem);
        let ok = !SetClipboardData(CF_DIB_ID, hmem).is_null();
        CloseClipboard();
        ok
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_clipboard_image_rgba(rgba: &[u8], width: u32, height: u32) -> bool {
    let Ok(png) = encode_rgba_to_fast_png(rgba, width, height) else {
        return false;
    };
    #[cfg(target_os = "macos")]
    {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp = std::env::temp_dir().join(format!("hibi_clip_{}_{}.png", std::process::id(), nanos));
        if std::fs::write(&tmp, &png).is_err() {
            return false;
        }
        let script = format!(
            "set the clipboard to (read (POSIX file \"{}\") as «class PNGf»)",
            tmp.to_string_lossy().replace('"', "")
        );
        let ok = std::process::Command::new("osascript")
            .args(["-e", &script])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        let _ = std::fs::remove_file(&tmp);
        ok
    }
    #[cfg(not(target_os = "macos"))]
    {
        use std::io::Write;
        use std::process::Stdio;
        for (bin, args) in [
            ("wl-copy", vec!["--type", "image/png"]),
            ("xclip", vec!["-selection", "clipboard", "-t", "image/png"]),
        ] {
            if let Ok(mut child) = std::process::Command::new(bin)
                .args(&args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                if let Some(mut stdin) = child.stdin.take() {
                    let _ = stdin.write_all(&png);
                }
                if let Ok(st) = child.wait() {
                    if st.success() {
                        return true;
                    }
                }
            }
        }
        false
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct HookHotkeyEvent {
    pub action: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HookMouseSelectionEvent {
    pub x: i32,
    pub y: i32,
}

pub type HookCallback = Arc<dyn Fn(HookEvent) + Send + Sync>;

#[derive(Debug, Clone)]
pub enum HookEvent {
    Hotkey(String),
    MouseSelected { x: i32, y: i32 },
    HotkeyRecorded {
        code: u32,
        display: String,
        valid: bool,
        control: Option<String>,
    },
}

struct SharedHookConfig {
    hotkeys: HotKeysOptions,
    exceptions: ExceptionsOptions,
    mouse_mode_on: bool,
    mouse_mode_only_ctrl: bool,
    own_pid: u32,
    callback: Option<HookCallback>,
}

static HOOK_STATE: once_cell::sync::Lazy<RwLock<SharedHookConfig>> =
    once_cell::sync::Lazy::new(|| {
        RwLock::new(SharedHookConfig {
            hotkeys: HotKeysOptions::default(),
            exceptions: ExceptionsOptions::default(),
            mouse_mode_on: false,
            mouse_mode_only_ctrl: false,
            own_pid: std::process::id(),
            callback: None,
        })
    });

#[cfg(target_os = "windows")]
const SWALLOW_KEYUP_TTL: Duration = Duration::from_secs(5);
const KEY_REPEAT_MAX_GAP: Duration = Duration::from_millis(1200);

#[cfg(target_os = "windows")]
static PRESSED_VKS: once_cell::sync::Lazy<Mutex<[Option<Instant>; 256]>> =
    once_cell::sync::Lazy::new(|| Mutex::new([None; 256]));

#[cfg(target_os = "windows")]
static SWALLOWED_VKS: once_cell::sync::Lazy<Mutex<[Option<Instant>; 256]>> =
    once_cell::sync::Lazy::new(|| Mutex::new([None; 256]));

#[cfg(target_os = "windows")]
static LAST_DOUBLE_HOTKEY: once_cell::sync::Lazy<Mutex<Option<(u32, Instant)>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(None));

static LAST_RECORDED_KEY: once_cell::sync::Lazy<Mutex<Option<(u32, Instant)>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(None));

#[cfg(target_os = "windows")]
static MOUSE_DOWN_STATE: once_cell::sync::Lazy<Mutex<Option<(i32, i32, Instant)>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(None));

#[cfg(target_os = "windows")]
static LAST_CLICK_RELEASE: once_cell::sync::Lazy<Mutex<Option<(i32, i32, Instant)>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(None));

#[cfg(target_os = "windows")]
static MODIFIER_DIRTY: AtomicBool = AtomicBool::new(false);
static RECORDING_HOTKEY: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static HOOK_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static HOOKS_RUNNING: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "windows")]
fn reset_hook_transient_state() {
    if let Ok(mut pressed) = PRESSED_VKS.lock() {
        *pressed = [None; 256];
    }
    if let Ok(mut swallowed) = SWALLOWED_VKS.lock() {
        *swallowed = [None; 256];
    }
    if let Ok(mut last) = LAST_DOUBLE_HOTKEY.lock() {
        *last = None;
    }
    MODIFIER_DIRTY.store(false, Ordering::SeqCst);
}

#[cfg(not(target_os = "windows"))]
fn reset_hook_transient_state() {}

pub fn set_hotkey_recording(active: bool) {
    RECORDING_HOTKEY.store(active, Ordering::SeqCst);
    if let Ok(mut g) = LAST_RECORDED_KEY.lock() {
        *g = None;
    }
    reset_hook_transient_state();
}

#[cfg(target_os = "windows")]
fn double_tap_window() -> Duration {
    let ms = unsafe { GetDoubleClickTime() };
    let clamped = if ms == 0 { 500 } else { ms.clamp(300, 750) };
    Duration::from_millis(clamped as u64)
}

pub fn update_hook_config(
    hotkeys: HotKeysOptions,
    exceptions: ExceptionsOptions,
    mouse_mode_on: bool,
    mouse_mode_only_ctrl: bool,
) {
    if let Ok(mut g) = HOOK_STATE.write() {
        g.hotkeys = hotkeys;
        g.exceptions = exceptions;
        g.mouse_mode_on = mouse_mode_on;
        g.mouse_mode_only_ctrl = mouse_mode_only_ctrl;
    }
    reset_hook_transient_state();
}

#[cfg(target_os = "windows")]
pub fn stop_global_hooks() {
    let tid = HOOK_THREAD_ID.swap(0, Ordering::SeqCst);
    HOOKS_RUNNING.store(false, Ordering::SeqCst);
    reset_hook_transient_state();
    if tid != 0 {
        unsafe {
            PostThreadMessageW(tid, WM_QUIT, 0, 0);
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn stop_global_hooks() {
    HOOKS_RUNNING.store(false, Ordering::SeqCst);
    reset_hook_transient_state();
}

#[cfg(target_os = "windows")]
pub fn start_global_hooks(callback: HookCallback) {
    if HOOKS_RUNNING.swap(true, Ordering::SeqCst) {
        if let Ok(mut g) = HOOK_STATE.write() {
            g.callback = Some(callback);
        }
        return;
    }

    if let Ok(mut g) = HOOK_STATE.write() {
        g.callback = Some(callback);
    }

    let _ = thread::Builder::new()
        .name("qt-win32-hooks".into())
        .spawn(move || unsafe {
            HOOK_THREAD_ID.store(GetCurrentThreadId(), Ordering::SeqCst);
            let k_hook: HHOOK = SetWindowsHookExW(
                WH_KEYBOARD_LL,
                Some(ll_keyboard_proc),
                std::ptr::null_mut(),
                0,
            );
            let m_hook: HHOOK = SetWindowsHookExW(
                WH_MOUSE_LL,
                Some(ll_mouse_proc),
                std::ptr::null_mut(),
                0,
            );

            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            if !k_hook.is_null() {
                UnhookWindowsHookEx(k_hook);
            }
            if !m_hook.is_null() {
                UnhookWindowsHookEx(m_hook);
            }
            reset_hook_transient_state();
            HOOKS_RUNNING.store(false, Ordering::SeqCst);
        });
}

#[cfg(not(target_os = "windows"))]
pub fn start_global_hooks(callback: HookCallback) {
    HOOKS_RUNNING.store(true, Ordering::SeqCst);
    if let Ok(mut g) = HOOK_STATE.write() {
        g.callback = Some(callback);
    }
}

fn is_mod_vk(vk: u32) -> bool {
    matches!(
        vk,
        0x10 | 0x11 | 0x12 | 0x5B | 0x5C | 0xA0 | 0xA1 | 0xA2 | 0xA3 | 0xA4 | 0xA5
    )
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LiveModKeys {
    pub l_alt: bool,
    pub r_alt: bool,
    pub g_alt: bool,
    pub l_ctrl: bool,
    pub r_ctrl: bool,
    pub g_ctrl: bool,
    pub l_shift: bool,
    pub r_shift: bool,
    pub g_shift: bool,
    pub l_win: bool,
    pub r_win: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ResolvedModifiers {
    pub alt: bool,
    pub ctrl: bool,
    pub shift: bool,
    pub win: bool,
    pub is_altgr: bool,
}

pub fn resolve_live_modifiers(state: LiveModKeys, kb_flags: u32) -> ResolvedModifiers {
    let is_altgr = state.r_alt && (state.l_ctrl || state.g_ctrl) && !state.r_ctrl && !state.l_alt;
    let shift = state.l_shift || state.r_shift || state.g_shift;
    let win = state.l_win || state.r_win;
    if is_altgr {
        return ResolvedModifiers {
            alt: false,
            ctrl: false,
            shift,
            win,
            is_altgr: true,
        };
    }
    let ctrl = state.l_ctrl || state.r_ctrl || state.g_ctrl;
    let alt = state.l_alt || state.r_alt || state.g_alt || ((kb_flags & 0x20) != 0);
    ResolvedModifiers {
        alt,
        ctrl,
        shift,
        win,
        is_altgr: false,
    }
}

pub fn has_other_modifier_held(state: LiveModKeys, released_vk: u8) -> bool {
    let ctrl = match released_vk {
        0x11 => false,
        0xA2 => state.r_ctrl,
        0xA3 => state.l_ctrl,
        _ => state.l_ctrl || state.r_ctrl || state.g_ctrl,
    };
    let shift = match released_vk {
        0x10 => false,
        0xA0 => state.r_shift,
        0xA1 => state.l_shift,
        _ => state.l_shift || state.r_shift || state.g_shift,
    };
    let alt = match released_vk {
        0x12 => false,
        0xA4 => state.r_alt,
        0xA5 => state.l_alt,
        _ => state.l_alt || state.r_alt || state.g_alt,
    };
    let win = match released_vk {
        0x5B => state.r_win,
        0x5C => state.l_win,
        _ => state.l_win || state.r_win,
    };
    ctrl || shift || alt || win
}

pub fn is_fresh_keydown(
    prev_press: Option<Instant>,
    was_swallowed: bool,
    os_already_down: bool,
    now: Instant,
) -> bool {
    let Some(last_ts) = prev_press else {
        return true;
    };
    if !was_swallowed && !os_already_down {
        return true;
    }
    now.saturating_duration_since(last_ts) > KEY_REPEAT_MAX_GAP
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeydownDecision {
    pub trigger_action: Option<&'static str>,
    pub swallow: bool,
}

pub fn decide_keydown_action(
    matched: Option<(&'static str, bool)>,
    fresh_down: bool,
    base: u32,
    last_double: &mut Option<(u32, Instant)>,
    now: Instant,
    double_window: Duration,
) -> KeydownDecision {
    let Some((action, is_dbl)) = matched else {
        if fresh_down {
            *last_double = None;
        }
        return KeydownDecision {
            trigger_action: None,
            swallow: false,
        };
    };

    if !is_dbl {
        if fresh_down {
            *last_double = None;
            return KeydownDecision {
                trigger_action: Some(action),
                swallow: true,
            };
        }
        return KeydownDecision {
            trigger_action: None,
            swallow: true,
        };
    }

    if !fresh_down {
        return KeydownDecision {
            trigger_action: None,
            swallow: false,
        };
    }

    if let Some((prev_base, ts)) = *last_double {
        if prev_base == base && now.saturating_duration_since(ts) <= double_window {
            *last_double = None;
            return KeydownDecision {
                trigger_action: Some(action),
                swallow: true,
            };
        }
    }

    *last_double = Some((base, now));
    KeydownDecision {
        trigger_action: None,
        swallow: false,
    }
}

#[cfg(target_os = "windows")]
fn query_live_mod_keys() -> LiveModKeys {
    unsafe {
        let down = |vk: u16| (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0;
        LiveModKeys {
            l_alt: down(VK_LMENU),
            r_alt: down(VK_RMENU),
            g_alt: down(VK_MENU),
            l_ctrl: down(VK_LCONTROL),
            r_ctrl: down(VK_RCONTROL),
            g_ctrl: down(VK_CONTROL),
            l_shift: down(VK_LSHIFT),
            r_shift: down(VK_RSHIFT),
            g_shift: down(VK_SHIFT),
            l_win: down(VK_LWIN),
            r_win: down(VK_RWIN),
        }
    }
}

#[cfg(target_os = "windows")]
fn current_modifiers() -> (bool, bool, bool, bool) {
    let r = resolve_live_modifiers(query_live_mod_keys(), 0);
    (r.alt, r.ctrl, r.shift, r.win)
}

pub fn encode_hotkey_press(vk: u8, alt: bool, ctrl: bool, shift: bool, win: bool) -> u32 {
    let mut mods: u32 = 0;
    if alt || matches!(vk, 0x12 | 0xA4 | 0xA5) {
        mods |= 0x01;
    }
    if ctrl || matches!(vk, 0x11 | 0xA2 | 0xA3) {
        mods |= 0x02;
    }
    if shift || matches!(vk, 0x10 | 0xA0 | 0xA1) {
        mods |= 0x04;
    }
    if win || matches!(vk, 0x5B | 0x5C) {
        mods |= 0x08;
    }
    let key_byte = if is_mod_vk(vk as u32) { 0 } else { vk as u32 };
    (mods << 8) | key_byte
}

fn is_bare_typing_vk(vk: u8) -> bool {
    matches!(vk, 0x30..=0x5A | 0x20 | 0x0D | 0x09 | 0x08 | 0xBA..=0xDF | 0xE2)
}

fn is_unsafe_typing_hotkey(raw: u32) -> bool {
    let mods = (raw >> 8) & 0x0F;
    let vk = (raw & 0xFF) as u8;
    (mods == 0 || mods == 0x04) && is_bare_typing_vk(vk)
}

fn is_reserved_os_hotkey(raw: u32) -> bool {
    const RESERVED_OS_CODES: &[u32] = &[
        0x0243,
        0x0256,
        0x0258,
        0x025A,
        0x0241,
        0x0253,
        0x0173,
        0x0109,
        0x011B,
        0x021B,
        0x084C,
        0x0844,
        0x0852,
        0x0845,
        0x0809,
        0x061B,
        0x032E,
    ];
    RESERVED_OS_CODES.contains(&raw)
}

pub fn is_runtime_safe_hotkey(raw: u32) -> bool {
    if raw == 0 || (raw & 0x0FFF) == 0 {
        return false;
    }
    if is_reserved_os_hotkey(raw) {
        return false;
    }
    if is_unsafe_typing_hotkey(raw) {
        return false;
    }
    true
}

pub fn find_hotkey_match(hk: &HotKeysOptions, base: u32) -> Option<(&'static str, bool)> {
    if (base & 0x0FFF) == 0 {
        return None;
    }
    let list: [(&'static str, u32); 18] = [
        ("main_window", hk.hot_key_main_window),
        ("popup_window", hk.hot_key_popup_window),
        ("popup_window_reverse", hk.hot_key_popup_window_reverse),
        ("dictionary", hk.hot_key_dictionary),
        ("listen_text", hk.hot_key_listen_text),
        ("listen_translation", hk.hot_key_listen_translation),
        ("replace_selection", hk.hot_key_replace_selection),
        ("history", hk.hot_key_history),
        ("keyboard", hk.hot_key_keyboard),
        ("switch_mouse_mode", hk.hot_key_switch_mouse_mode),
        ("text_recognition", hk.hot_key_text_recognition),
        ("speech_input", hk.hot_key_speech_input),
        ("convert_text_layout", hk.hot_key_convert_text_layout),
        ("copy_translation", hk.hot_key_copy_translation),
        ("translate_clipboard", hk.hot_key_translate_clipboard),
        ("translate_clipboard_main", hk.hot_key_translate_clipboard_in_main_window),
        ("translate_clipboard_popup", hk.hot_key_translate_clipboard_in_popup_window),
        ("dictionary_clipboard", hk.hot_key_dictionary_clipboard),
    ];

    for &(name, raw) in &list {
        if is_runtime_safe_hotkey(raw) && (raw & 0x8000) == 0 && (raw & 0x0FFF) == base {
            return Some((name, false));
        }
    }
    for &(name, raw) in &list {
        if is_runtime_safe_hotkey(raw) && (raw & 0x8000) != 0 && (raw & 0x0FFF) == base {
            return Some((name, true));
        }
    }
    None
}

pub fn validate_hotkeys_no_conflicts(hk: &HotKeysOptions) -> Result<(), String> {
    let entries: [(&'static str, u32); 18] = [
        ("HotKeyMainWindow", hk.hot_key_main_window),
        ("HotKeyPopupWindow", hk.hot_key_popup_window),
        ("HotKeyPopupWindowReverse", hk.hot_key_popup_window_reverse),
        ("HotKeyDictionary", hk.hot_key_dictionary),
        ("HotKeyListenText", hk.hot_key_listen_text),
        ("HotKeyListenTranslation", hk.hot_key_listen_translation),
        ("HotKeyReplaceSelection", hk.hot_key_replace_selection),
        ("HotKeyHistory", hk.hot_key_history),
        ("HotKeyKeyboard", hk.hot_key_keyboard),
        ("HotKeySwitchMouseMode", hk.hot_key_switch_mouse_mode),
        ("HotKeyTextRecognition", hk.hot_key_text_recognition),
        ("HotKeySpeechInput", hk.hot_key_speech_input),
        ("HotKeyConvertTextLayout", hk.hot_key_convert_text_layout),
        ("HotKeyCopyTranslation", hk.hot_key_copy_translation),
        ("HotKeyTranslateClipboard", hk.hot_key_translate_clipboard),
        ("HotKeyTranslateClipboardInMainWindow", hk.hot_key_translate_clipboard_in_main_window),
        ("HotKeyTranslateClipboardInPopupWindow", hk.hot_key_translate_clipboard_in_popup_window),
        ("HotKeyDictionaryClipboard", hk.hot_key_dictionary_clipboard),
    ];

    let mut seen_exact: std::collections::HashMap<u32, &'static str> =
        std::collections::HashMap::new();
    let mut seen_base: std::collections::HashMap<u32, (&'static str, u32)> =
        std::collections::HashMap::new();

    for (name, raw) in entries {
        if raw == 0 || (raw & 0x0FFF) == 0 {
            continue;
        }
        let disp = HotkeySpec::from_u32(raw).display_string();
        if let Some(prev) = seen_exact.insert(raw, name) {
            return Err(format!(
                "Conflito de atalho duplicado ({disp}) entre {prev} e {name}."
            ));
        }
        let base = raw & !0x8000;
        if let Some((prev, prev_raw)) = seen_base.insert(base, (name, raw)) {
            if prev_raw != raw {
                return Err(format!(
                    "Single/double-tap conflict ({disp}) between {prev} and {name}."
                ));
            }
        }
        if is_reserved_os_hotkey(raw) {
            return Err(format!(
                "Reserved system shortcut ({disp}) blocked in {name}."
            ));
        }
        if is_unsafe_typing_hotkey(raw) {
            return Err(format!(
                "Unsafe typing key ({disp}) without Ctrl/Alt/Win blocked in {name}."
            ));
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn ll_keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && lparam != 0 {
        let kb = &*(lparam as *const KBDLLHOOKSTRUCT);
        let msg = wparam as u32;
        let is_down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
        let is_up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
        let vk_idx = (kb.vkCode & 0xFF) as usize;
        let vk_u8 = vk_idx as u8;

        if (kb.flags & 0x10) != 0 {
            if is_up {
                if let Ok(mut pressed) = PRESSED_VKS.lock() {
                    pressed[vk_idx] = None;
                }
            }
            return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
        }

        let now = Instant::now();
        let mut fresh_down = false;
        if is_down {
            let os_already_down = (GetAsyncKeyState(vk_idx as i32) as u16 & 0x8000) != 0;
            let was_swallowed = SWALLOWED_VKS
                .lock()
                .ok()
                .and_then(|s| s[vk_idx])
                .map_or(false, |ts| now.saturating_duration_since(ts) <= SWALLOW_KEYUP_TTL);
            if let Ok(mut pressed) = PRESSED_VKS.lock() {
                fresh_down = is_fresh_keydown(pressed[vk_idx], was_swallowed, os_already_down, now);
                pressed[vk_idx] = Some(now);
            }
        } else if is_up {
            if let Ok(mut pressed) = PRESSED_VKS.lock() {
                pressed[vk_idx] = None;
            }
            if let Ok(mut swallowed) = SWALLOWED_VKS.lock() {
                if let Some(ts) = swallowed[vk_idx].take() {
                    if now.saturating_duration_since(ts) <= SWALLOW_KEYUP_TTL {
                        return 1;
                    }
                }
            }
        }

        if is_down && vk_u8 == 0xA2 && kb.scanCode == 0x21D {
            MODIFIER_DIRTY.store(true, Ordering::SeqCst);
        }

        let live_mods = query_live_mod_keys();
        let resolved = resolve_live_modifiers(live_mods, kb.flags);
        let (alt, ctrl, shift, win) = (
            resolved.alt,
            resolved.ctrl,
            resolved.shift,
            resolved.win,
        );

        if RECORDING_HOTKEY.load(Ordering::SeqCst) {
            let (own_pid, cb) = match HOOK_STATE.read() {
                Ok(g) => (g.own_pid, g.callback.clone()),
                Err(_) => (0, None),
            };
            if let Some(cb) = cb {
                if is_foreground_own_process(own_pid) {
                    let os_intercepted = (win && !is_mod_vk(kb.vkCode)) || vk_u8 == 0x2C;
                    if is_down && os_intercepted {
                        if !fresh_down {
                            return 1;
                        }
                        MODIFIER_DIRTY.store(true, Ordering::SeqCst);
                        let base = encode_hotkey_press(vk_u8, alt, ctrl, shift, win);
                        let win_dur = double_tap_window();
                        let recorded_code = if let Ok(mut last) = LAST_RECORDED_KEY.lock() {
                            if let Some((prev, ts)) = *last {
                                if prev == base && ts.elapsed() <= win_dur {
                                    *last = None;
                                    base | 0x8000
                                } else {
                                    *last = Some((base, now));
                                    base
                                }
                            } else {
                                *last = Some((base, now));
                                base
                            }
                        } else {
                            base
                        };
                        let display = HotkeySpec::from_u32(recorded_code).display_string();
                        let cb2 = Arc::clone(&cb);
                        thread::spawn(move || {
                            cb2(HookEvent::HotkeyRecorded {
                                code: recorded_code,
                                display,
                                valid: true,
                                control: None,
                            });
                        });
                        if let Ok(mut swallowed) = SWALLOWED_VKS.lock() {
                            swallowed[vk_idx] = Some(now);
                        }
                        return 1;
                    }
                    return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
                }
            }
        }

        if is_down && !is_mod_vk(kb.vkCode) {
            MODIFIER_DIRTY.store(true, Ordering::SeqCst);
            if resolved.is_altgr {
                if let Ok(mut swallowed) = SWALLOWED_VKS.lock() {
                    swallowed[vk_idx] = None;
                }
                return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
            }

            let base = encode_hotkey_press(vk_u8, alt, ctrl, shift, win);
            let match_info = match HOOK_STATE.read() {
                Ok(g) if g.hotkeys.enable_hot_keys => {
                    if let Some(m) = find_hotkey_match(&g.hotkeys, base) {
                        g.callback
                            .as_ref()
                            .map(|cb| (m, g.own_pid, g.exceptions.clone(), Arc::clone(cb)))
                    } else {
                        None
                    }
                }
                _ => None,
            };

            let Some(((action, is_dbl), own_pid, exceptions, cb)) = match_info else {
                if fresh_down {
                    if let Ok(mut g) = LAST_DOUBLE_HOTKEY.lock() {
                        *g = None;
                    }
                }
                if let Ok(mut swallowed) = SWALLOWED_VKS.lock() {
                    swallowed[vk_idx] = None;
                }
                return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
            };

            let fg = GetForegroundWindow();
            let (exe, cls, pid) = query_hwnd_exe_and_class(fg);
            if pid != own_pid
                && !is_trigger_allowed_by_exceptions(
                    &exe,
                    &cls,
                    &exceptions,
                    PopupTriggerKind::HotkeyCtrlCC,
                )
            {
                if let Ok(mut swallowed) = SWALLOWED_VKS.lock() {
                    swallowed[vk_idx] = None;
                }
                return CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam);
            }

            let decision = if let Ok(mut last) = LAST_DOUBLE_HOTKEY.lock() {
                decide_keydown_action(
                    Some((action, is_dbl)),
                    fresh_down,
                    base,
                    &mut last,
                    now,
                    double_tap_window(),
                )
            } else {
                KeydownDecision {
                    trigger_action: None,
                    swallow: false,
                }
            };

            if let Some(act_name) = decision.trigger_action {
                let act = act_name.to_string();
                let cb2 = Arc::clone(&cb);
                thread::spawn(move || {
                    thread::sleep(Duration::from_millis(30));
                    cb2(HookEvent::Hotkey(act));
                });
            }

            if decision.swallow {
                if let Ok(mut swallowed) = SWALLOWED_VKS.lock() {
                    swallowed[vk_idx] = Some(now);
                }
                return 1;
            }
            if let Ok(mut swallowed) = SWALLOWED_VKS.lock() {
                swallowed[vk_idx] = None;
            }
        } else if is_up && is_mod_vk(kb.vkCode) {
            if !has_other_modifier_held(live_mods, vk_u8) {
                let dirty = MODIFIER_DIRTY.swap(false, Ordering::SeqCst);
                if !dirty {
                    let base = encode_hotkey_press(vk_u8, false, false, false, false);
                    let match_info = match HOOK_STATE.read() {
                        Ok(g) if g.hotkeys.enable_hot_keys => {
                            if let Some((action, true)) = find_hotkey_match(&g.hotkeys, base) {
                                g.callback
                                    .as_ref()
                                    .map(|cb| (action, g.own_pid, g.exceptions.clone(), Arc::clone(cb)))
                            } else {
                                None
                            }
                        }
                        _ => None,
                    };
                    if let Some((action, own_pid, exceptions, cb)) = match_info {
                        let fg = GetForegroundWindow();
                        let (exe, cls, pid) = query_hwnd_exe_and_class(fg);
                        if pid == own_pid
                            || is_trigger_allowed_by_exceptions(
                                &exe,
                                &cls,
                                &exceptions,
                                PopupTriggerKind::HotkeyCtrlCC,
                            )
                        {
                            let win_dur = double_tap_window();
                            let mut trigger = false;
                            if let Ok(mut last) = LAST_DOUBLE_HOTKEY.lock() {
                                if let Some((prev_base, ts)) = *last {
                                    if prev_base == base
                                        && now.saturating_duration_since(ts) <= win_dur
                                    {
                                        *last = None;
                                        trigger = true;
                                    } else {
                                        *last = Some((base, now));
                                    }
                                } else {
                                    *last = Some((base, now));
                                }
                            }
                            if trigger {
                                let act = action.to_string();
                                let cb2 = Arc::clone(&cb);
                                thread::spawn(move || {
                                    thread::sleep(Duration::from_millis(30));
                                    cb2(HookEvent::Hotkey(act));
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn ll_mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && lparam != 0 {
        let ms = &*(lparam as *const MSLLHOOKSTRUCT);
        let msg = wparam as u32;

        if msg == WM_LBUTTONDOWN {
            if let Ok(mut d) = MOUSE_DOWN_STATE.lock() {
                *d = Some((ms.pt.x, ms.pt.y, Instant::now()));
            }
        } else if msg == WM_LBUTTONUP {
            let (mouse_on, ctrl_only, exceptions, own_pid, cb) = match HOOK_STATE.read() {
                Ok(g) => (
                    g.mouse_mode_on,
                    g.mouse_mode_only_ctrl,
                    g.exceptions.clone(),
                    g.own_pid,
                    g.callback.clone(),
                ),
                Err(_) => (false, false, ExceptionsOptions::default(), 0, None),
            };

            if mouse_on {
                if let Some(cb) = cb {
                    let down = MOUSE_DOWN_STATE.lock().ok().and_then(|mut g| g.take());
                    let is_drag = down.map_or(false, |(dx, dy, _)| {
                        (ms.pt.x - dx).abs() > 8 || (ms.pt.y - dy).abs() > 4
                    });

                    let is_double_click = {
                        let mut dbl = false;
                        if let Ok(mut prev) = LAST_CLICK_RELEASE.lock() {
                            if let Some((px, py, ts)) = *prev {
                                if ts.elapsed() <= Duration::from_millis(450)
                                    && (ms.pt.x - px).abs() <= 6
                                    && (ms.pt.y - py).abs() <= 6
                                {
                                    dbl = true;
                                    *prev = None;
                                } else {
                                    *prev = Some((ms.pt.x, ms.pt.y, Instant::now()));
                                }
                            } else {
                                *prev = Some((ms.pt.x, ms.pt.y, Instant::now()));
                            }
                        }
                        dbl
                    };

                    if is_drag || is_double_click {
                        let ctrl_ok = !ctrl_only
                            || ((GetAsyncKeyState(VK_CONTROL as i32) as u16 & 0x8000) != 0);
                        if ctrl_ok {
                            let fg = GetForegroundWindow();
                            let (exe, cls, pid) = query_hwnd_exe_and_class(fg);
                            if pid != own_pid
                                && is_trigger_allowed_by_exceptions(
                                    &exe,
                                    &cls,
                                    &exceptions,
                                    PopupTriggerKind::MouseSelection,
                                )
                            {
                                let x = ms.pt.x;
                                let y = ms.pt.y;
                                let cb2 = Arc::clone(&cb);
                                thread::spawn(move || {
                                    thread::sleep(Duration::from_millis(65));
                                    cb2(HookEvent::MouseSelected { x, y });
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hotkey_spec_roundtrip_and_display() {
        assert_eq!(HotkeySpec::from_u32(0).display_string(), "");

        let main_spec = HotkeySpec::from_u32(33472);
        assert_eq!(main_spec.vk, 0xC0);
        assert!(main_spec.ctrl);
        assert!(!main_spec.alt);
        assert!(!main_spec.shift);
        assert!(!main_spec.win);
        assert!(main_spec.double_tap);
        let main_disp = main_spec.display_string();
        assert!(
            main_disp.starts_with("Double ") && main_disp.to_ascii_uppercase().contains("CTRL"),
            "unexpected 33472 display: {main_disp}"
        );
        assert_eq!(
            HotkeySpec::to_u32(false, true, false, false, true, 0xC0),
            33472
        );

        let mod_spec = HotkeySpec::from_u32(33280);
        assert_eq!(mod_spec.vk, 0);
        assert!(mod_spec.ctrl && mod_spec.double_tap);
        assert_eq!(HotkeySpec::to_u32(false, true, false, false, true, 0), 33280);
        assert_eq!(
            HotkeySpec::to_u32(false, true, false, false, true, 0xA2),
            33280
        );

        assert_eq!(
            HotkeySpec::from_u32(581).display_string().to_ascii_uppercase(),
            "CTRL + E"
        );
        assert_eq!(
            HotkeySpec::from_u32(593).display_string().to_ascii_uppercase(),
            "CTRL + Q"
        );
        assert_eq!(
            HotkeySpec::from_u32(1617).display_string().to_ascii_uppercase(),
            "CTRL + SHIFT + Q"
        );
        assert_eq!(
            HotkeySpec::to_u32(false, true, true, false, false, b'Q'),
            1617
        );

        let def = HotKeysOptions::default();
        assert_eq!(find_hotkey_match(&def, 0x02C0), Some(("main_window", true)));
        assert_eq!(
            find_hotkey_match(&def, 0x0251),
            Some(("popup_window", false))
        );
        assert_eq!(
            find_hotkey_match(&def, 0x0351),
            Some(("popup_window_reverse", false))
        );
        assert_eq!(find_hotkey_match(&def, 0x0651), Some(("dictionary", false)));
        assert_eq!(find_hotkey_match(&def, 0x0245), Some(("listen_text", false)));
    }

    #[test]
    fn crop_rgba_to_png_produces_valid_cropped_png() {
        let w = 20i32;
        let h = 20i32;
        let mut buf = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let off = ((y * w + x) * 4) as usize;
                buf[off] = (x * 10) as u8;
                buf[off + 1] = (y * 10) as u8;
                buf[off + 2] = 99;
                buf[off + 3] = 255;
            }
        }
        let (cropped_rgba, png_bytes, cw, ch) =
            crop_rgba_to_png(&buf, w, h, 4, 5, 8, 6).expect("crop ok");
        assert_eq!((cw, ch), (8, 6));
        assert_eq!(cropped_rgba[0], 40);
        assert_eq!(cropped_rgba[1], 50);
        assert_eq!(cropped_rgba[2], 99);
        assert_eq!(cropped_rgba[3], 255);

        let decoded = image::load_from_memory(&png_bytes).expect("decode cropped png");
        assert_eq!(decoded.width(), 8);
        assert_eq!(decoded.height(), 6);
    }

    #[test]
    fn exceptions_filter_rules() {
        let ex = ExceptionsOptions::default();
        assert!(!is_window_allowed_by_exceptions("notepad.exe", "SysListView32", &ex));
        assert!(!is_window_allowed_by_exceptions("mstsc.exe", "TscShellContainerClass", &ex));
        assert!(is_window_allowed_by_exceptions("notepad.exe", "Edit", &ex));

        let allowlist = ExceptionsOptions {
            disabled: Vec::new(),
            enabled: vec![("chrome.exe".into(), "".into())],
            disabled_mode: false,
            ..Default::default()
        };
        assert!(is_window_allowed_by_exceptions("chrome.exe", "Chrome_WidgetWin_1", &allowlist));
        assert!(!is_window_allowed_by_exceptions("notepad.exe", "Edit", &allowlist));
    }

    #[test]
    fn hotkey_conflict_validation_blocks_invalid_configs() {
        let def = HotKeysOptions::default();
        assert!(validate_hotkeys_no_conflicts(&def).is_ok());

        let mut dup = def.clone();
        dup.hot_key_history = dup.hot_key_popup_window;
        assert!(validate_hotkeys_no_conflicts(&dup).is_err());

        let mut overlap = def.clone();
        overlap.hot_key_history = dup.hot_key_popup_window | 0x8000;
        assert!(validate_hotkeys_no_conflicts(&overlap).is_err());

        let mut os_res = def.clone();
        os_res.hot_key_history = 0x0243;
        assert!(validate_hotkeys_no_conflicts(&os_res).is_err());

        let mut bare = def.clone();
        bare.hot_key_history = 0x0041;
        assert!(validate_hotkeys_no_conflicts(&bare).is_err());

        let mut shift_only = def.clone();
        shift_only.hot_key_history = 0x0445;
        assert!(validate_hotkeys_no_conflicts(&shift_only).is_err());

        let mut shift_fn = def.clone();
        shift_fn.hot_key_history = 0x0477;
        assert!(validate_hotkeys_no_conflicts(&shift_fn).is_ok());
    }

    #[test]
    fn live_modifier_resolution_never_latches_and_detects_altgr() {
        let released = resolve_live_modifiers(LiveModKeys::default(), 0);
        assert_eq!(
            released,
            ResolvedModifiers {
                alt: false,
                ctrl: false,
                shift: false,
                win: false,
                is_altgr: false,
            }
        );
        let bare_e = encode_hotkey_press(b'E', released.alt, released.ctrl, released.shift, released.win);
        assert_eq!(bare_e, 0x0045);
        assert_eq!(find_hotkey_match(&HotKeysOptions::default(), bare_e), None);

        let altgr = resolve_live_modifiers(
            LiveModKeys {
                l_ctrl: true,
                g_ctrl: true,
                r_alt: true,
                g_alt: true,
                ..Default::default()
            },
            0x20,
        );
        assert!(altgr.is_altgr);
        assert!(!altgr.ctrl);
        assert!(!altgr.alt);

        let left_ctrl_alt = resolve_live_modifiers(
            LiveModKeys {
                l_ctrl: true,
                g_ctrl: true,
                l_alt: true,
                g_alt: true,
                ..Default::default()
            },
            0x20,
        );
        assert!(!left_ctrl_alt.is_altgr);
        assert!(left_ctrl_alt.ctrl);
        assert!(left_ctrl_alt.alt);

        assert!(!has_other_modifier_held(
            LiveModKeys {
                l_ctrl: true,
                g_ctrl: true,
                ..Default::default()
            },
            0xA2,
        ));
        assert!(has_other_modifier_held(
            LiveModKeys {
                l_ctrl: true,
                g_ctrl: true,
                l_shift: true,
                g_shift: true,
                ..Default::default()
            },
            0xA2,
        ));
    }

    #[test]
    fn runtime_match_ignores_unsafe_legacy_typing_and_os_hotkeys() {
        let mut legacy = HotKeysOptions::default();
        legacy.hot_key_listen_text = 0x0045;
        legacy.hot_key_history = 0x0445;
        legacy.hot_key_copy_translation = 0x0243;

        assert_eq!(find_hotkey_match(&legacy, 0x0045), None);
        assert_eq!(find_hotkey_match(&legacy, 0x0445), None);
        assert_eq!(find_hotkey_match(&legacy, 0x0243), None);
        assert_eq!(find_hotkey_match(&legacy, 0x0251), Some(("popup_window", false)));
    }

    #[test]
    fn double_tap_first_press_passes_through_and_second_tap_triggers() {
        let now = Instant::now();
        let win = Duration::from_millis(500);
        let mut last: Option<(u32, Instant)> = None;

        let first = decide_keydown_action(
            Some(("main_window", true)),
            true,
            0x02C0,
            &mut last,
            now,
            win,
        );
        assert_eq!(
            first,
            KeydownDecision {
                trigger_action: None,
                swallow: false,
            }
        );
        assert!(last.is_some());

        let repeat = decide_keydown_action(
            Some(("main_window", true)),
            false,
            0x02C0,
            &mut last,
            now + Duration::from_millis(120),
            win,
        );
        assert_eq!(
            repeat,
            KeydownDecision {
                trigger_action: None,
                swallow: false,
            }
        );

        let second = decide_keydown_action(
            Some(("main_window", true)),
            true,
            0x02C0,
            &mut last,
            now + Duration::from_millis(250),
            win,
        );
        assert_eq!(
            second,
            KeydownDecision {
                trigger_action: Some("main_window"),
                swallow: true,
            }
        );
        assert!(last.is_none());
    }

    #[test]
    fn fresh_keydown_heals_stale_latches_without_repeating_held_hotkeys() {
        let now = Instant::now();
        assert!(is_fresh_keydown(None, false, false, now));
        assert!(is_fresh_keydown(Some(now), false, false, now + Duration::from_millis(50)));
        assert!(!is_fresh_keydown(Some(now), false, true, now + Duration::from_millis(50)));
        assert!(!is_fresh_keydown(Some(now), true, false, now + Duration::from_millis(300)));
        assert!(is_fresh_keydown(Some(now), true, false, now + Duration::from_millis(1500)));
    }
}
