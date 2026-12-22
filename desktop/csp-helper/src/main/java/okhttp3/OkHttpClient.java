package okhttp3;

import com.macbox.csp.HostBridge;
import java.io.IOException;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/** OkHttp-compatible facade whose only transport is MacBox's HostBridge. */
public final class OkHttpClient {
    public OkHttpClient() {}
    private OkHttpClient(Builder builder) {}
    public Builder newBuilder() { return new Builder(); }
    public Call newCall(Request request) {
        return new Call() {
            private volatile boolean canceled;
            @Override public Response execute() throws IOException {
                if (canceled) throw new IOException("Canceled");
                Map<String, String> headers = request.headers().singleValues();
                if (request.body() != null && request.body().contentType() != null && !headers.containsKey("content-type")) {
                    headers.put("content-type", request.body().contentType().toString());
                }
                HostBridge.Response response = HostBridge.request(request.url().toString(), request.method(), headers, request.body() == null ? null : request.body().bytes());
                return new Response(response.status, response.headers, response.body, request, response.url);
            }
            @Override public void cancel() { canceled = true; }
            @Override public boolean isCanceled() { return canceled; }
            @Override public Call clone() { return newCall(request); }
            @Override public Request request() { return request; }
        };
    }
    public static final class Builder {
        public Builder() {}
        public Builder connectTimeout(long value, TimeUnit unit) { return this; }
        public Builder readTimeout(long value, TimeUnit unit) { return this; }
        public Builder writeTimeout(long value, TimeUnit unit) { return this; }
        public Builder callTimeout(long value, TimeUnit unit) { return this; }
        public Builder followRedirects(boolean value) { return this; }
        public Builder followSslRedirects(boolean value) { return this; }
        public Builder retryOnConnectionFailure(boolean value) { return this; }
        public Builder dns(Dns value) { return this; }
        public Builder hostnameVerifier(javax.net.ssl.HostnameVerifier value) { return this; }
        public Builder sslSocketFactory(javax.net.ssl.SSLSocketFactory value, javax.net.ssl.X509TrustManager manager) { return this; }
        public OkHttpClient build() { return new OkHttpClient(this); }
    }
}
