package android.webkit;

import android.content.Context;

/**
 * Minimal WebView settings surface. getDefaultUserAgent returns the helper's own
 * identity string (a real value, not a fabricated device), and is a common
 * harmless call that must not require rendering.
 */
public final class WebSettings {
    private WebSettings() {}
    public static String getDefaultUserAgent(Context context) {
        return "MacBox/0.3 (Android Spider isolated helper)";
    }
}
