package okhttp3;

import java.util.Map;

public final class Request {
    private final HttpUrl url;
    private final String method;
    private final Headers headers;
    private final RequestBody body;
    private Request(Builder builder) { url = builder.url; method = builder.method; headers = builder.headers.build(); body = builder.body; }
    public HttpUrl url() { return url; }
    public String method() { return method; }
    public Headers headers() { return headers; }
    public RequestBody body() { return body; }
    public Builder newBuilder() {
        Builder builder = new Builder().url(url);
        builder.method = method; builder.body = body; builder.headers = headers.newBuilder();
        return builder;
    }
    public static final class Builder {
        private HttpUrl url;
        private String method = "GET";
        private RequestBody body;
        private Headers.Builder headers = new Headers.Builder();
        public Builder url(String value) { url = HttpUrl.get(value); return this; }
        public Builder url(HttpUrl value) { url = value; return this; }
        public Builder get() { method = "GET"; body = null; return this; }
        public Builder post(RequestBody value) { method = "POST"; body = value; return this; }
        public Builder method(String value, RequestBody requestBody) { method = value; body = requestBody; return this; }
        public Builder addHeader(String name, String value) { headers.add(name, value); return this; }
        public Builder header(String name, String value) { headers.set(name, value); return this; }
        public Builder removeHeader(String name) { headers.removeAll(name); return this; }
        public Builder headers(Headers value) { headers = value.newBuilder(); return this; }
        public Request build() { if (url == null) throw new IllegalStateException("url == null"); return new Request(this); }
    }
}
