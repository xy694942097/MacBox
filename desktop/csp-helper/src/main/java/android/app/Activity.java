package android.app;

import android.content.ComponentName;
import android.content.Context;

/** Type-compatible headless Activity; no Android UI is exposed. */
public class Activity extends Context {
    public ComponentName getComponentName() { return new ComponentName("com.macbox.csp.helper", "HeadlessActivity"); }
}
