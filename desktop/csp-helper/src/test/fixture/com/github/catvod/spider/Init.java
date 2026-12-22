package com.github.catvod.spider;

import android.content.Context;

/** Optional initializer fixture: context is retained, but background threads stay forbidden. */
public final class Init {
    private static Context context;

    public static void init(Context value) {
        context = value;
        new Thread(() -> { }, "fixture-background-init").start();
    }

    public static Context context() {
        return context;
    }
}
