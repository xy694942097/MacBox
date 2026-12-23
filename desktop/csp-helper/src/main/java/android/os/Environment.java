package android.os;

import java.io.File;

/**
 * Minimal Android storage-surface contract. The isolated helper has no external
 * storage: the returned paths are process-local logical names that mirror the
 * Context cache/files pattern, and any real read/write stays denied by the
 * security manager. getExternalStorageState reports MEDIA_REMOVED so a
 * well-behaved spider skips external storage instead of being handed a fake
 * writable directory.
 */
public final class Environment {
    public static final String MEDIA_MOUNTED = "mounted";
    public static final String MEDIA_MOUNTED_READ_ONLY = "mounted_ro";
    public static final String MEDIA_REMOVED = "removed";
    public static final String MEDIA_UNMOUNTED = "unmounted";
    public static final String DIRECTORY_DOWNLOADS = "Download";
    public static final String DIRECTORY_MOVIES = "Movies";
    public static final String DIRECTORY_MUSIC = "Music";
    public static final String DIRECTORY_PICTURES = "Pictures";

    private Environment() {}
    public static File getExternalStorageDirectory() { return new File("external"); }
    public static File getDataDirectory() { return new File("data"); }
    public static File getRootDirectory() { return new File("system"); }
    public static File getDownloadCacheDirectory() { return new File("cache"); }
    public static File getExternalStoragePublicDirectory(String type) { return new File("external", type); }
    public static String getExternalStorageState() { return MEDIA_REMOVED; }
    public static String getExternalStorageState(File path) { return MEDIA_REMOVED; }
}
