package com.macbox.csp;

import java.net.URL;
import java.net.URLClassLoader;

/** Marker loader used by the security manager to identify converted DEX frames. */
final class DexClassLoader extends URLClassLoader {
    DexClassLoader(URL[] urls, ClassLoader parent) { super(urls, parent); }
}
