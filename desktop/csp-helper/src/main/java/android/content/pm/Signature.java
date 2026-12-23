package android.content.pm;

import java.util.Arrays;

/**
 * Minimal signature surface. The sandbox has no real APK signature, so this only
 * exists for linkage: a Spider that reads {@code PackageInfo.signatures} gets an
 * empty array and no fabricated identity.
 */
public class Signature {
    private final byte[] bytes;

    public Signature(byte[] signature) {
        this.bytes = signature == null ? new byte[0] : Arrays.copyOf(signature, signature.length);
    }

    public byte[] toByteArray() { return Arrays.copyOf(bytes, bytes.length); }

    @Override public int hashCode() { return Arrays.hashCode(bytes); }

    @Override public boolean equals(Object other) {
        return other instanceof Signature && Arrays.equals(bytes, ((Signature) other).bytes);
    }
}
