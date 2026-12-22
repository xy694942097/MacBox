package okhttp3;

import java.io.Closeable;
import java.util.Map;

public final class Response implements Closeable {
    private final int code;
    private final Headers headers;
    private final ResponseBody body;
    private final Request request;
    private final String url;
    Response(int code, Map<String, String> headers, byte[] bytes, Request request, String url) {
        this.code = code;
        this.headers = Headers.of(headers);
        this.request = request;
        this.url = url;
        this.body = new ResponseBody(bytes, this.headers.get("content-type"));
    }
    public int code() { return code; }
    public boolean isSuccessful() { return code >= 200 && code < 300; }
    public String message() { return ""; }
    public Headers headers() { return headers; }
    public String header(String name) { return headers.get(name); }
    public ResponseBody body() { return body; }
    public Request request() { return request; }
    public String url() { return url; }
    @Override public void close() {}
}
