package okhttp3;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.List;

public interface Dns {
    Dns SYSTEM = hostname -> { throw new UnknownHostException("DNS is handled by the MacBox host bridge"); };
    List<InetAddress> lookup(String hostname) throws UnknownHostException;
}
