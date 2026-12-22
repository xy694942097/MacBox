package android.net;

import java.net.URI;
import java.net.URISyntaxException;

public class Uri {
    private final URI value;
    private Uri(URI value) { this.value = value; }
    public static Uri parse(String value) {
        try { return new Uri(new URI(value)); }
        catch (URISyntaxException error) { throw new IllegalArgumentException(error); }
    }
    public String getHost() { return value.getHost(); }
    public String getScheme() { return value.getScheme(); }
    public String getPath() { return value.getPath(); }
    public String getQuery() { return value.getQuery(); }
    @Override public String toString() { return value.toString(); }
}
