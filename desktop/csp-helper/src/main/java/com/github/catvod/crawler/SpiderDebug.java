package com.github.catvod.crawler;

/** CatVod diagnostics are intentionally discarded inside the protocol helper. */
public final class SpiderDebug {
    private SpiderDebug() {}
    public static void log(String message) {}
    public static void log(Throwable error) {}
    public static void json(String value) {}
}
