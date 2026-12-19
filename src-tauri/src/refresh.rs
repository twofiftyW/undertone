//! Let WebKit use the display clock when the GTK backend provides one.
use std::ffi::c_void;
use webkit2gtk::{glib::object::ObjectType, WebViewExt};

pub fn follow_display(view: webkit2gtk::WebView) {
    let Some(settings) = view.settings() else { return };
    // These WebKitFeature APIs are newer than the Rust GTK3 bindings.
    // Lookup at runtime keeps the player usable on older WebKitGTK installs.
    type List = unsafe extern "C" fn() -> *mut c_void;
    type Find = unsafe extern "C" fn(*mut c_void, *const libc::c_char) -> *mut c_void;
    type Set = unsafe extern "C" fn(*mut c_void, *mut c_void, libc::c_int);
    type Release = unsafe extern "C" fn(*mut c_void);
    // SAFETY: signatures match WebKitSettings.h and WebKitFeature.h. The
    // feature is borrowed from the owned list, released after applying it
    // on the GTK thread. No webview pointer escapes the callback.
    unsafe {
        macro_rules! symbol {
            ($name:expr, $ty:ty) => {{
                let ptr = libc::dlsym(libc::RTLD_DEFAULT, $name.as_ptr());
                if ptr.is_null() { return; }
                std::mem::transmute::<*mut c_void, $ty>(ptr)
            }};
        }
        let all = symbol!(c"webkit_settings_get_all_features", List);
        let find = symbol!(c"webkit_feature_list_find", Find);
        let set = symbol!(c"webkit_settings_set_feature_enabled", Set);
        let release = symbol!(c"webkit_feature_list_unref", Release);
        let list = all();
        if list.is_null() { return; }
        let preference = find(list, c"PreferPageRenderingUpdatesNear60FPS".as_ptr());
        if !preference.is_null() {
            set(settings.as_ptr().cast(), preference, 0);
        }
        release(list);
    }
}
