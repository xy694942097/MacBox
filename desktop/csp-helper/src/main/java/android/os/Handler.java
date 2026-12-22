package android.os;

/** Headless compatibility: callbacks run synchronously within the bounded helper operation. */
public class Handler {
    public Handler() {}
    public Handler(Looper looper) {}
    public boolean post(Runnable runnable) { runnable.run(); return true; }
    public boolean postDelayed(Runnable runnable, long delayMillis) { runnable.run(); return true; }
    public void removeCallbacks(Runnable runnable) {}
}
