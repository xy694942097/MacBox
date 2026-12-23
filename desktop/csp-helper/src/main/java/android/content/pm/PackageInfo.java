package android.content.pm;

/** Minimal package-info surface returned by {@link PackageManager} lookups. */
public class PackageInfo {
    public String packageName;
    public int versionCode;
    public String versionName;
    public String applicationLabel;
    /** The sandbox has no real APK signature; always empty, never fabricated. */
    public Signature[] signatures = new Signature[0];
}
