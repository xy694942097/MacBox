package okhttp3;

import java.net.Socket;

/**
 * A facade has no real socket: every request is carried by the MacBox host
 * bridge. {@link Interceptor.Chain#connection()} returns null, so a spider that
 * introspects the connection sees the honest "no live connection" answer instead
 * of a fabricated route or handshake.
 */
public interface Connection {
    Route route();
    Socket socket();
    Handshake handshake();
    Protocol protocol();
}
