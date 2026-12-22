package android.util;

/** No-op Android logging bridge; source output is never written to protocol stdout. */
public final class Log {
    private Log() {}
    public static int d(String tag, String message) { return 0; }
    public static int e(String tag, String message) { return 0; }
    public static int e(String tag, String message, Throwable error) { return 0; }
    public static int i(String tag, String message) { return 0; }
    public static int w(String tag, String message) { return 0; }
    public static int printStackTrace(Throwable error) { return 0; }
}
