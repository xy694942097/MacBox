package android.app;

import android.content.Context;

/** Headless application context shared by Init and Spider instances. */
public class Application extends Context {
    public Context getApplicationContext() { return this; }
    public String getPackageName() { return "com.macbox.csp.helper"; }
}
