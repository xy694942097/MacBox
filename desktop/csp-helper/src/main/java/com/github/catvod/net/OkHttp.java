package com.github.catvod.net;

import com.macbox.csp.HostBridge;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Map;

/** Common CatVod convenience calls routed through the MacBox host bridge. */
public final class OkHttp {
    private OkHttp() {}
    public static String string(String url) throws IOException { return string(url, Collections.emptyMap()); }
    public static String string(String url, Map<String, String> headers) throws IOException {
        HostBridge.Response response = HostBridge.request(url, "GET", headers, null);
        if (response.status < 200 || response.status >= 400) throw new IOException("HTTP " + response.status);
        return new String(response.body, StandardCharsets.UTF_8);
    }
    public static byte[] bytes(String url) throws IOException {
        HostBridge.Response response = HostBridge.request(url, "GET", Collections.emptyMap(), null);
        if (response.status < 200 || response.status >= 400) throw new IOException("HTTP " + response.status);
        return response.body;
    }
    public static String post(String url, String body, Map<String, String> headers) throws IOException {
        HostBridge.Response response = HostBridge.request(url, "POST", headers, body.getBytes(StandardCharsets.UTF_8));
        if (response.status < 200 || response.status >= 400) throw new IOException("HTTP " + response.status);
        return new String(response.body, StandardCharsets.UTF_8);
    }
}
