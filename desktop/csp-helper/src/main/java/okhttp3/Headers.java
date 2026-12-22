package okhttp3;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class Headers {
    private final LinkedHashMap<String, List<String>> values;
    private Headers(LinkedHashMap<String, List<String>> values) { this.values = values; }
    public static Headers of(Map<String, String> map) {
        Builder builder = new Builder();
        if (map != null) map.forEach(builder::add);
        return builder.build();
    }
    public static Headers of(String... namesAndValues) {
        Builder builder = new Builder();
        for (int i = 0; i + 1 < namesAndValues.length; i += 2) builder.add(namesAndValues[i], namesAndValues[i + 1]);
        return builder.build();
    }
    public String get(String name) {
        List<String> found = values.get(name.toLowerCase());
        return found == null || found.isEmpty() ? null : found.get(found.size() - 1);
    }
    public int size() { return values.size(); }
    public String name(int index) { return new ArrayList<>(values.keySet()).get(index); }
    public String value(int index) { return get(name(index)); }
    public Map<String, List<String>> toMultimap() { return Collections.unmodifiableMap(values); }
    public Builder newBuilder() { Builder builder = new Builder(); values.forEach((name, list) -> list.forEach(value -> builder.add(name, value))); return builder; }
    Map<String, String> singleValues() {
        LinkedHashMap<String, String> result = new LinkedHashMap<>();
        values.forEach((name, list) -> result.put(name, String.join(", ", list)));
        return result;
    }
    public static final class Builder {
        private final LinkedHashMap<String, List<String>> values = new LinkedHashMap<>();
        public Builder add(String name, String value) {
            String key = name.toLowerCase();
            List<String> list = values.get(key);
            if (list == null) {
                list = new ArrayList<>();
                values.put(key, list);
            }
            list.add(value);
            return this;
        }
        public Builder add(String line) { int colon = line.indexOf(':'); if (colon > 0) add(line.substring(0, colon).trim(), line.substring(colon + 1).trim()); return this; }
        public Builder set(String name, String value) { values.remove(name.toLowerCase()); return add(name, value); }
        public Builder removeAll(String name) { values.remove(name.toLowerCase()); return this; }
        public Headers build() { return new Headers(values); }
    }
}
