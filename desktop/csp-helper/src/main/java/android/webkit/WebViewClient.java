package android.webkit;

/**
 * WebView load callback surface with the real Android default behavior. Spiders
 * override shouldOverrideUrlLoading to intercept URLs; returning false means
 * "let the (absent) WebView handle it", which matches the stock default.
 */
public class WebViewClient {
    public WebViewClient() {}
    public boolean shouldOverrideUrlLoading(WebView view, String url) { return false; }
    public void onPageStarted(WebView view, String url) {}
    public void onPageFinished(WebView view, String url) {}
    public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {}
}
