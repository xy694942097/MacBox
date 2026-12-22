package android.content.pm;

/** Minimal Android type surface required for linkage by CatVod spiders. */
public abstract class PackageManager {
    public static class NameNotFoundException extends Exception {
        public NameNotFoundException() {}
        public NameNotFoundException(String name) { super(name); }
    }
}
