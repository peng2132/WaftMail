use serde::Deserialize;
use std::sync::LazyLock;
use tauri::{window::Color, Theme, WebviewWindow};
use windows_sys::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
};

#[derive(Deserialize)]
struct WindowColors {
    surface: [u8; 3],
    text: [u8; 3],
    frame: [u8; 3],
}

#[derive(Deserialize)]
struct WindowPalette {
    light: WindowColors,
    dark: WindowColors,
}

static PALETTE: LazyLock<WindowPalette> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/lib/windowsPalette.json"))
        .expect("valid bundled Windows palette")
});

pub(crate) fn apply(window: &WebviewWindow, theme: Theme) {
    let colors = if theme == Theme::Dark { &PALETTE.dark } else { &PALETTE.light };
    let [red, green, blue] = colors.surface;
    let _ = window.set_background_color(Some(Color(red, green, blue, 255)));
    let Ok(hwnd) = window.hwnd() else { return };
    for (attribute, [red, green, blue]) in [
        (DWMWA_CAPTION_COLOR, colors.surface),
        (DWMWA_TEXT_COLOR, colors.text),
        (DWMWA_BORDER_COLOR, colors.frame),
    ] {
        let color = u32::from(red) | (u32::from(green) << 8) | (u32::from(blue) << 16);
        // Older DWM versions retain their system caption colors. The client stays opaque.
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0,
                attribute as u32,
                (&color as *const u32).cast(),
                std::mem::size_of_val(&color) as u32,
            );
        }
    }
}
