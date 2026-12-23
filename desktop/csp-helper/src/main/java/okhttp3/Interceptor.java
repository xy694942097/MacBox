package okhttp3;

import java.io.IOException;
import java.util.concurrent.TimeUnit;

/**
 * OkHttp application-interceptor contract. Converted spiders add interceptors to
 * rewrite a request before it reaches the host bridge; the facade runs them for
 * real, in order, ending in the single bridge hop.
 */
public interface Interceptor {
    Response intercept(Chain chain) throws IOException;

    interface Chain {
        Request request();
        Response proceed(Request request) throws IOException;
        Connection connection();
        Call call();
        int connectTimeoutMillis();
        Chain withConnectTimeout(int timeout, TimeUnit unit);
        int readTimeoutMillis();
        Chain withReadTimeout(int timeout, TimeUnit unit);
        int writeTimeoutMillis();
        Chain withWriteTimeout(int timeout, TimeUnit unit);
    }
}
