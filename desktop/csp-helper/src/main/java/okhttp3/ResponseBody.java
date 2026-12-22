package okhttp3;

import com.macbox.csp.HostBridge;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

public final class ResponseBody {
    private final byte[] bytes;
    private final MediaType type;
    ResponseBody(byte[] bytes, String contentType) { this.bytes = bytes; this.type = MediaType.parse(contentType); }
    public byte[] bytes() { return bytes; }
    public String string() { return new String(bytes, StandardCharsets.UTF_8); }
    public InputStream byteStream() { return new ByteArrayInputStream(bytes); }
    public long contentLength() { return bytes.length; }
    public MediaType contentType() { return type; }
    public void close() {}
}
