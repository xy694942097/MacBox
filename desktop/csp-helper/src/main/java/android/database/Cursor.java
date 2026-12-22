package android.database;

/** Type contract only; no Android content provider is exposed by the helper. */
public interface Cursor extends AutoCloseable {
    @Override void close();
}
