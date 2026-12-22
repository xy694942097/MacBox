package android.provider;

import android.content.ContentResolver;

/** No Android secure settings or device identifiers are available to converted code. */
public final class Settings {
    private Settings() {}
    public static final class Secure {
        public static final String ANDROID_ID = "android_id";
        private Secure() {}
        public static String getString(ContentResolver resolver, String name) { return null; }
    }
}
