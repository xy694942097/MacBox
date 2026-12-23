package okhttp3;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * In-memory multipart/form-data encoding. Converted spiders that POST a
 * multipart body get a real RFC 7578 body (boundary, content-disposition, part
 * bytes), never a fabricated no-op. Parts hold bytes that already live in the
 * process; reading a local file is still denied by the security manager.
 */
public final class MultipartBody extends RequestBody {
    public static final MediaType MIXED = MediaType.get("multipart/mixed");
    public static final MediaType ALTERNATIVE = MediaType.get("multipart/alternative");
    public static final MediaType DIGEST = MediaType.get("multipart/digest");
    public static final MediaType PARALLEL = MediaType.get("multipart/parallel");
    public static final MediaType FORM = MediaType.get("multipart/form-data");

    private final List<Part> parts;
    private final String boundary;
    private final MediaType contentType;

    private MultipartBody(List<Part> parts, String boundary, MediaType contentType, byte[] encoded) {
        super(contentType, encoded);
        this.parts = parts;
        this.boundary = boundary;
        this.contentType = contentType;
    }

    @Override public MediaType contentType() { return contentType; }
    public List<Part> parts() { return Collections.unmodifiableList(parts); }
    public int size() { return parts.size(); }
    public String boundary() { return boundary; }

    public static final class Part {
        private final String disposition;
        private final RequestBody body;
        private Part(String disposition, RequestBody body) { this.disposition = disposition; this.body = body; }
        public static Part create(RequestBody body) { return new Part("form-data", body); }
        public static Part createFormData(String name, String value) {
            return new Part("form-data; name=\"" + name + "\"", RequestBody.create((MediaType) null, value));
        }
        public static Part createFormData(String name, String filename, RequestBody body) {
            return new Part("form-data; name=\"" + name + "\"; filename=\"" + filename + "\"", body);
        }
        public RequestBody body() { return body; }
        String disposition() { return disposition; }
    }

    public static final class Builder {
        private MediaType type = FORM;
        private final List<Part> parts = new ArrayList<>();
        private final String boundary = "macbox-" + Long.toHexString(System.nanoTime());

        public Builder setType(MediaType value) { if (value != null) type = value; return this; }
        public Builder addPart(RequestBody body) { if (body != null) parts.add(Part.create(body)); return this; }
        public Builder addFormDataPart(String name, String value) { parts.add(Part.createFormData(name, value)); return this; }
        public Builder addFormDataPart(String name, String filename, RequestBody body) {
            parts.add(Part.createFormData(name, filename, body));
            return this;
        }

        public MultipartBody build() {
            byte[] encoded = encode();
            MediaType fullType = MediaType.get(type + "; boundary=" + boundary);
            return new MultipartBody(parts, boundary, fullType, encoded);
        }

        private byte[] encode() {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] dash = "--".getBytes(StandardCharsets.UTF_8);
            byte[] crlf = "\r\n".getBytes(StandardCharsets.UTF_8);
            byte[] boundaryBytes = boundary.getBytes(StandardCharsets.UTF_8);
            for (Part part : parts) {
                out.writeBytes(dash);
                out.writeBytes(boundaryBytes);
                out.writeBytes(crlf);
                out.writeBytes(("Content-Disposition: " + part.disposition()).getBytes(StandardCharsets.UTF_8));
                out.writeBytes(crlf);
                MediaType partType = part.body().contentType();
                if (partType != null) {
                    out.writeBytes(("Content-Type: " + partType).getBytes(StandardCharsets.UTF_8));
                    out.writeBytes(crlf);
                }
                out.writeBytes(crlf);
                out.writeBytes(part.body().bytes());
                out.writeBytes(crlf);
            }
            out.writeBytes(dash);
            out.writeBytes(boundaryBytes);
            out.writeBytes(dash);
            out.writeBytes(crlf);
            return out.toByteArray();
        }
    }
}
