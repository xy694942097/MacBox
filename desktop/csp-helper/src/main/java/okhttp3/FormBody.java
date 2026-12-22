package okhttp3;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

public final class FormBody extends RequestBody {
    private FormBody(String encoded) { super(MediaType.get("application/x-www-form-urlencoded"), encoded.getBytes(StandardCharsets.UTF_8)); }
    public static final class Builder {
        private final Map<String, String> values = new LinkedHashMap<>();
        public Builder add(String name, String value) { values.put(name, value); return this; }
        public Builder addEncoded(String name, String value) { values.put(name, value); return this; }
        public FormBody build() {
            StringBuilder encoded = new StringBuilder();
            values.forEach((name, value) -> {
                if (encoded.length() > 0) encoded.append('&');
                encoded.append(URLEncoder.encode(name, StandardCharsets.UTF_8)).append('=').append(URLEncoder.encode(value, StandardCharsets.UTF_8));
            });
            return new FormBody(encoded.toString());
        }
    }
}
