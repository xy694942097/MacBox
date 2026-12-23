package okhttp3;

import java.security.Principal;
import java.security.cert.Certificate;
import java.util.Collections;
import java.util.List;

/** Linkage-only handshake placeholder; TLS terminates in the host, not here. */
public final class Handshake {
    private Handshake() {}
    public static Handshake get(javax.net.ssl.SSLSession session) { return null; }
    public List<Certificate> peerCertificates() { return Collections.emptyList(); }
    public List<Certificate> localCertificates() { return Collections.emptyList(); }
    public Principal peerPrincipal() { return null; }
    public Principal localPrincipal() { return null; }
    public CipherSuite cipherSuite() { return CipherSuite.NONE; }
    public TlsVersion tlsVersion() { return TlsVersion.NONE; }
    @Override public boolean equals(Object other) { return other instanceof Handshake; }
    @Override public int hashCode() { return 0; }
}
