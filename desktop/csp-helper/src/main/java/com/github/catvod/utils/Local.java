package com.github.catvod.utils;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Per-process in-memory Local compatibility; no host filesystem is exposed. */
public final class Local {
    private static final Map<String, String> VALUES = new ConcurrentHashMap<>();
    private final String site;
    public Local(String site) { this.site = site == null ? "" : site; }
    public String get(String key) { return VALUES.getOrDefault(site + "\n" + key, ""); }
    public String get(String key, String fallback) { return VALUES.getOrDefault(site + "\n" + key, fallback); }
    public void put(String key, String value) { if (value == null) VALUES.remove(site + "\n" + key); else VALUES.put(site + "\n" + key, value); }
    public void remove(String key) { VALUES.remove(site + "\n" + key); }
    public void clear() { VALUES.keySet().removeIf(key -> key.startsWith(site + "\n")); }
}
