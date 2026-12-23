package okhttp3;

import com.macbox.csp.HostBridge;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/** OkHttp-compatible facade whose only transport is MacBox's HostBridge. */
public final class OkHttpClient {
    private final List<Interceptor> interceptors;
    public OkHttpClient() { this.interceptors = Collections.emptyList(); }
    private OkHttpClient(Builder builder) { this.interceptors = Collections.unmodifiableList(new ArrayList<>(builder.interceptors)); }
    public Builder newBuilder() {
        Builder builder = new Builder();
        builder.interceptors.addAll(this.interceptors);
        return builder;
    }
    public Call newCall(Request request) {
        return new Call() {
            private volatile boolean canceled;
            @Override public Response execute() throws IOException {
                if (canceled) throw new IOException("Canceled");
                return new RealInterceptorChain(OkHttpClient.this, interceptors, 0, request, this).proceed(request);
            }
            @Override public void cancel() { canceled = true; }
            @Override public boolean isCanceled() { return canceled; }
            @Override public Call clone() { return newCall(request); }
            @Override public Request request() { return request; }
        };
    }

    /** Runs application interceptors in order, ending in the single bridge hop. */
    private static final class RealInterceptorChain implements Interceptor.Chain {
        private final OkHttpClient client;
        private final List<Interceptor> interceptors;
        private final int index;
        private final Request request;
        private final Call call;
        RealInterceptorChain(OkHttpClient client, List<Interceptor> interceptors, int index, Request request, Call call) {
            this.client = client;
            this.interceptors = interceptors;
            this.index = index;
            this.request = request;
            this.call = call;
        }
        @Override public Request request() { return request; }
        @Override public Call call() { return call; }
        @Override public Connection connection() { return null; }
        @Override public int connectTimeoutMillis() { return 10_000; }
        @Override public Interceptor.Chain withConnectTimeout(int timeout, TimeUnit unit) { return this; }
        @Override public int readTimeoutMillis() { return 10_000; }
        @Override public Interceptor.Chain withReadTimeout(int timeout, TimeUnit unit) { return this; }
        @Override public int writeTimeoutMillis() { return 10_000; }
        @Override public Interceptor.Chain withWriteTimeout(int timeout, TimeUnit unit) { return this; }
        @Override public Response proceed(Request request) throws IOException {
            if (index >= interceptors.size()) return executeNetwork(request);
            Interceptor next = interceptors.get(index);
            return next.intercept(new RealInterceptorChain(client, interceptors, index + 1, request, call));
        }
    }

    private static Response executeNetwork(Request request) throws IOException {
        Map<String, String> headers = request.headers().singleValues();
        if (request.body() != null && request.body().contentType() != null && !headers.containsKey("content-type")) {
            headers.put("content-type", request.body().contentType().toString());
        }
        HostBridge.Response response = HostBridge.request(request.url().toString(), request.method(), headers, request.body() == null ? null : request.body().bytes());
        return new Response(response.status, response.headers, response.body, request, response.url);
    }

    public static final class Builder {
        private final List<Interceptor> interceptors = new ArrayList<>();
        public Builder() {}
        public Builder addInterceptor(Interceptor value) { if (value != null) interceptors.add(value); return this; }
        public Builder addNetworkInterceptor(Interceptor value) { if (value != null) interceptors.add(value); return this; }
        public Builder connectTimeout(long value, TimeUnit unit) { return this; }
        public Builder readTimeout(long value, TimeUnit unit) { return this; }
        public Builder writeTimeout(long value, TimeUnit unit) { return this; }
        public Builder callTimeout(long value, TimeUnit unit) { return this; }
        public Builder followRedirects(boolean value) { return this; }
        public Builder followSslRedirects(boolean value) { return this; }
        public Builder retryOnConnectionFailure(boolean value) { return this; }
        public Builder dns(Dns value) { return this; }
        public Builder proxy(java.net.Proxy value) { return this; }
        public Builder proxySelector(java.net.ProxySelector value) { return this; }
        public Builder hostnameVerifier(javax.net.ssl.HostnameVerifier value) { return this; }
        public Builder sslSocketFactory(javax.net.ssl.SSLSocketFactory value, javax.net.ssl.X509TrustManager manager) { return this; }
        public OkHttpClient build() { return new OkHttpClient(this); }
    }
}
