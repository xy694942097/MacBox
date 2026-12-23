package okhttp3;

/** Minimal TLS cipher-suite marker used only by the linkage-only handshake. */
public final class CipherSuite {
    public static final CipherSuite NONE = new CipherSuite("NONE");
    private final String javaName;
    private CipherSuite(String javaName) { this.javaName = javaName; }
    public String javaName() { return javaName; }
    @Override public String toString() { return javaName; }
}
