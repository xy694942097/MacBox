package android.app;

import android.content.Context;

/**
 * Linkage-only Android dialog surface. A headless helper cannot present UI, so
 * construction is harmless but {@link #show()} fails loudly with a native
 * unsupported error instead of pretending a dialog appeared.
 */
public class Dialog {
    public Dialog(Context context) {}
    public Dialog(Context context, int themeResId) {}
    public void show() { throw new UnsupportedOperationException("Native Android Dialog UI is not supported"); }
    public void dismiss() {}
    public void hide() {}
    public void setTitle(CharSequence title) {}
    public void setTitle(int titleId) {}
    public void setCancelable(boolean flag) {}
    public void setCanceledOnTouchOutside(boolean cancel) {}
    public boolean isShowing() { return false; }
}
