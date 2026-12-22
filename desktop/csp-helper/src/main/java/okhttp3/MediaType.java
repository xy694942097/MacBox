package okhttp3;

public final class MediaType {
    private final String value;
    private MediaType(String value) { this.value = value; }
    public static MediaType parse(String value) { return value == null ? null : new MediaType(value); }
    public static MediaType get(String value) { return parse(value); }
    @Override public String toString() { return value; }
}
