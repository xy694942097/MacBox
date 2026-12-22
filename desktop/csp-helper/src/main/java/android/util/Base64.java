package android.util;

public final class Base64 {
    public static final int DEFAULT = 0;
    public static final int NO_PADDING = 1;
    public static final int NO_WRAP = 2;
    public static final int URL_SAFE = 8;
    private Base64() {}
    public static String encodeToString(byte[] input, int flags) {
        java.util.Base64.Encoder encoder = (flags & URL_SAFE) != 0
            ? java.util.Base64.getUrlEncoder() : java.util.Base64.getEncoder();
        if ((flags & NO_PADDING) != 0) encoder = encoder.withoutPadding();
        return encoder.encodeToString(input);
    }
    public static byte[] decode(String input, int flags) {
        return (flags & URL_SAFE) != 0 ? java.util.Base64.getUrlDecoder().decode(input) : java.util.Base64.getDecoder().decode(input);
    }
}
