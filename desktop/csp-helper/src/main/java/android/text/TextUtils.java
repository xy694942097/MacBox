package android.text;

public final class TextUtils {
    private TextUtils() {}
    public static boolean isEmpty(CharSequence value) { return value == null || value.length() == 0; }
    public static String join(CharSequence delimiter, Iterable<?> values) {
        StringBuilder result = new StringBuilder();
        for (Object value : values) {
            if (result.length() > 0) result.append(delimiter);
            result.append(value);
        }
        return result.toString();
    }
}
