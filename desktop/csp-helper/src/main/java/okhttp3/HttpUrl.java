package okhttp3;

import java.net.URI;

public final class HttpUrl {
    private final String value;
    private HttpUrl(String value) { this.value = value; }
    public static HttpUrl parse(String value) {
        if (value == null) return null;
        try {
            // Rules often concatenate titles into a path/query, including literal spaces.
            // Preserve already encoded text. The host bridge still validates every URL.
            URI uri = URI.create(value.replace(" ", "%20"));
            if (uri.getRawAuthority() != null && uri.getRawAuthority().contains("%20")) return null;
            return new HttpUrl(uri.toString());
        } catch (IllegalArgumentException error) {
            return null;
        }
    }
    public static HttpUrl get(String value) { HttpUrl parsed = parse(value); if (parsed == null) throw new IllegalArgumentException("Invalid URL"); return parsed; }
    public String scheme() { return URI.create(value).getScheme(); }
    public String host() { return URI.create(value).getHost(); }
    public String encodedPath() { return URI.create(value).getRawPath(); }
    public String query() { return URI.create(value).getQuery(); }
    public HttpUrl resolve(String link) { return get(URI.create(value).resolve(link).toString()); }
    @Override public String toString() { return value; }
}
