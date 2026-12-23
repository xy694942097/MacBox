package android.webkit;

import android.content.Context;

/**
 * Linkage-only WebView surface. Rendering a page needs a real Android UI and a
 * JavaScript engine, which the isolated helper does not provide; constructing a
 * WebView therefore fails loudly instead of silently producing no output.
 */
public class WebView {
    public WebView(Context context) {
        throw new UnsupportedOperationException("Native Android WebView rendering is not supported");
    }
}
