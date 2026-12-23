package android.content.pm;

/** Minimal application-info surface returned by {@link PackageManager} lookups. */
public class ApplicationInfo {
    public String packageName;
    public int flags;
    public String className;
    public int uid;
}
