use std::{sync::Mutex, time::Duration};
use windows::{
    core::{h, HSTRING, Interface, Result},
    Data::Xml::Dom::XmlDocument,
    Foundation::{DateTime, IReference, PropertyValue},
    UI::Notifications::{NotificationSetting, ToastNotification, ToastNotificationManager},
    Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID,
};

pub(crate) fn identify_process(id: &str) {
    if let Err(error) = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(id)) } {
        tracing::warn!(%error, "could not identify the Windows notification sender");
    }
}

fn registration_notification() -> Result<ToastNotification> {
    let xml = XmlDocument::new()?;
    xml.LoadXml(h!(r#"<toast><visual><binding template="ToastGeneric"><text>Waft</text></binding></visual><audio silent="true"/></toast>"#))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    toast.SetSuppressPopup(true)?;
    toast.SetTag(h!("waft-permission"))?;
    toast.SetGroup(h!("waft-setup"))?;
    // WinRT DateTime counts 100 ns intervals since 1601.
    let expires = (chrono::Utc::now().timestamp_millis() + 15_000) * 10_000 + 116_444_736_000_000_000;
    let expires: IReference<DateTime> = PropertyValue::CreateDateTime(DateTime { UniversalTime: expires })?.cast()?;
    toast.SetExpirationTime(&expires)?;
    Ok(toast)
}

pub(crate) fn setting(id: &str) -> Result<NotificationSetting> {
    const NOT_FOUND: i32 = 0x80070490u32 as i32;
    static REGISTERING: Mutex<()> = Mutex::new(());
    let id = HSTRING::from(id);
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&id)?;
    let read = || notifier.Setting();
    let unregistered = |value: &Result<NotificationSetting>| value.as_ref().is_err_and(|e| e.code().0 == NOT_FOUND);
    let state = read();
    if !unregistered(&state) { return state; }

    // For unpackaged Win32 apps Setting is unavailable until Windows has seen the sender once.
    // The Microsoft Toolkit uses a suppressed, expiring notification and removes only its own tag.
    let _lock = REGISTERING.lock().unwrap_or_else(|e| e.into_inner());
    let state = read();
    if !unregistered(&state) { return state; }
    notifier.Show(&registration_notification()?)?;
    let _ = ToastNotificationManager::History()?.RemoveGroupedTagWithId(h!("waft-permission"), h!("waft-setup"), &id);
    for delay in [20, 80, 200] {
        let state = read();
        if !unregistered(&state) { return state; }
        std::thread::sleep(Duration::from_millis(delay));
    }
    read()
}

#[cfg(test)]
#[test]
fn permission_registration_has_no_banner_or_sound() {
    let toast = registration_notification().unwrap();
    assert!(toast.SuppressPopup().unwrap());
    assert!(toast.Content().unwrap().GetXml().unwrap().to_string().contains(r#"silent="true""#));
    assert!(toast.ExpirationTime().unwrap().Value().unwrap().UniversalTime > 0);
}
