package okhttp3;

import java.nio.charset.StandardCharsets;

public abstract class RequestBody {
    private final MediaType type;
    private final byte[] bytes;
    protected RequestBody(MediaType type, byte[] bytes) { this.type = type; this.bytes = bytes; }
    public MediaType contentType() { return type; }
    public long contentLength() { return bytes.length; }
    byte[] bytes() { return bytes; }
    public static RequestBody create(MediaType type, String value) { return create(type, value.getBytes(StandardCharsets.UTF_8)); }
    public static RequestBody create(String value, MediaType type) { return create(type, value); }
    public static RequestBody create(MediaType type, byte[] value) {
        return new RequestBody(type, value == null ? new byte[0] : value) {};
    }
    public static RequestBody create(byte[] value, MediaType type) { return create(type, value); }
}
