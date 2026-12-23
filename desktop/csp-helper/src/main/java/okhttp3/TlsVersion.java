package okhttp3;

/** Minimal TLS version marker used only by the linkage-only handshake. */
public final class TlsVersion {
    public static final TlsVersion NONE = new TlsVersion("NONE");
    private final String javaName;
    private TlsVersion(String javaName) { this.javaName = javaName; }
    public String javaName() { return javaName; }
    @Override public String toString() { return javaName; }
}
