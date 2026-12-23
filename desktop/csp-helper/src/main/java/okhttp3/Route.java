package okhttp3;

import java.net.InetSocketAddress;
import java.net.Proxy;

/** Linkage-only route placeholder; the bridge never opens a socket. */
public final class Route {
    public Route() {}
    public Proxy proxy() { return null; }
    public InetSocketAddress socketAddress() { return null; }
}
