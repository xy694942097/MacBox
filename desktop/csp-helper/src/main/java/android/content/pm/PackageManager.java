package android.content.pm;

import java.util.ArrayList;
import java.util.List;

/**
 * Minimal Android package-manager surface required for linkage by CatVod spiders.
 *
 * The sandbox has no real package manager, so every lookup is a no-op or an
 * empty list, and permission checks report granted only to the converted code's
 * own process. This keeps linkage working (spiders that call
 * {@code context.getPackageManager()} early) without granting any real Android
 * capability.
 */
public class PackageManager {
    public static final int GET_ACTIVITIES = 0x00000001;
    public static final int GET_CONFIGURATIONS = 0x00004000;
    public static final int GET_META_DATA = 0x00000080;
    public static final int GET_PERMISSIONS = 0x00001000;
    public static final int GET_RECEIVERS = 0x00000002;
    public static final int GET_SERVICES = 0x00000004;
    public static final int GET_PROVIDERS = 0x00000008;
    public static final int GET_SIGNATURES = 0x00000040;
    public static final int MATCH_DEFAULT_ONLY = 0x00010000;
    public static final int MATCH_UNINSTALLED_PACKAGES = 0x00002000;
    public static final int PERMISSION_GRANTED = 0;
    public static final int PERMISSION_DENIED = -1;
    public static final int SIGNATURE_MATCH = 0;

    public static class NameNotFoundException extends Exception {
        public NameNotFoundException() {}
        public NameNotFoundException(String name) { super(name); }
    }

    /** Converted code runs as the helper's own process; no Android permission applies. */
    public int checkPermission(String permName, String pkgName) { return PERMISSION_GRANTED; }

    public int checkSignatures(String pkg1, String pkg2) { return SIGNATURE_MATCH; }

    public PackageInfo getPackageInfo(String packageName, int flags) throws NameNotFoundException {
        if (packageName == null || packageName.isEmpty()) throw new NameNotFoundException(String.valueOf(packageName));
        PackageInfo info = new PackageInfo();
        info.packageName = packageName;
        info.versionCode = 1;
        info.versionName = "1.0";
        return info;
    }

    /** No Android application is installed inside the sandbox. */
    public ApplicationInfo getApplicationInfo(String packageName, int flags) throws NameNotFoundException {
        throw new NameNotFoundException(String.valueOf(packageName));
    }

    public List<PackageInfo> getInstalledPackages(int flags) { return new ArrayList<>(); }

    public List<ApplicationInfo> getInstalledApplications(int flags) { return new ArrayList<>(); }
}
