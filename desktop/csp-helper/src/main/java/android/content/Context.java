package android.content;

import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

public class Context {
    private final Map<String, SharedPreferences> preferences = new ConcurrentHashMap<>();
    private final ContentResolver contentResolver = new ContentResolver();
    private final android.content.pm.PackageManager packageManager = new android.content.pm.PackageManager();
    public Context getApplicationContext() { return this; }
    public ContentResolver getContentResolver() { return contentResolver; }
    public android.content.pm.PackageManager getPackageManager() { return packageManager; }
    public String getPackageName() { return "com.macbox.csp.helper"; }
    /** A process-local logical path; converted code still has no filesystem permission. */
    public java.io.File getCacheDir() { return new java.io.File("cache"); }
    public java.io.File getFilesDir() { return new java.io.File("files"); }
    public SharedPreferences getSharedPreferences(String name, int mode) {
        String key = name == null ? "default" : name;
        SharedPreferences existing = preferences.get(key);
        if (existing != null) return existing;
        SharedPreferences created = new MemoryPreferences();
        SharedPreferences raced = preferences.putIfAbsent(key, created);
        return raced == null ? created : raced;
    }

    private static final class MemoryPreferences implements SharedPreferences, SharedPreferences.Editor {
        private final Map<String, Object> values = new HashMap<>();
        @Override public synchronized Map<String, ?> getAll() { return Collections.unmodifiableMap(new HashMap<>(values)); }
        @Override public synchronized String getString(String key, String fallback) { Object value = values.get(key); return value instanceof String ? (String) value : fallback; }
        @Override public synchronized int getInt(String key, int fallback) { Object value = values.get(key); return value instanceof Integer ? (Integer) value : fallback; }
        @Override public synchronized long getLong(String key, long fallback) { Object value = values.get(key); return value instanceof Long ? (Long) value : fallback; }
        @Override public synchronized float getFloat(String key, float fallback) { Object value = values.get(key); return value instanceof Float ? (Float) value : fallback; }
        @Override public synchronized boolean getBoolean(String key, boolean fallback) { Object value = values.get(key); return value instanceof Boolean ? (Boolean) value : fallback; }
        @Override @SuppressWarnings("unchecked") public synchronized Set<String> getStringSet(String key, Set<String> fallback) {
            Object value = values.get(key); return value instanceof Set ? new HashSet<>((Set<String>) value) : fallback;
        }
        @Override public synchronized boolean contains(String key) { return values.containsKey(key); }
        @Override public SharedPreferences.Editor edit() { return this; }
        @Override public synchronized SharedPreferences.Editor putString(String key, String value) { values.put(key, value); return this; }
        @Override public synchronized SharedPreferences.Editor putInt(String key, int value) { values.put(key, value); return this; }
        @Override public synchronized SharedPreferences.Editor putLong(String key, long value) { values.put(key, value); return this; }
        @Override public synchronized SharedPreferences.Editor putFloat(String key, float value) { values.put(key, value); return this; }
        @Override public synchronized SharedPreferences.Editor putBoolean(String key, boolean value) { values.put(key, value); return this; }
        @Override public synchronized SharedPreferences.Editor putStringSet(String key, Set<String> value) { values.put(key, new HashSet<>(value)); return this; }
        @Override public synchronized SharedPreferences.Editor remove(String key) { values.remove(key); return this; }
        @Override public synchronized SharedPreferences.Editor clear() { values.clear(); return this; }
        @Override public boolean commit() { return true; }
        @Override public void apply() {}
    }
}
