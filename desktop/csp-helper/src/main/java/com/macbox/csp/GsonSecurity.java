package com.macbox.csp;

import java.lang.reflect.AccessibleObject;
import java.lang.reflect.Member;
import java.security.AccessController;
import java.security.PrivilegedAction;

/** Actual reflection target recorded by the build-time Gson safety instrumentation. */
public final class GsonSecurity {
    private static final ThreadLocal<Class<?>> TARGET = new ThreadLocal<>();
    private static final ThreadLocal<Class<?>> ANNOTATION = new ThreadLocal<>();

    private GsonSecurity() {}

    public static void inspectAnnotation(Class<?> type) {
        ANNOTATION.set(type);
    }

    static boolean hasConvertedSerializedNameAnnotation() {
        return ANNOTATION.get() == com.google.gson.annotations.SerializedName.class && hasConvertedTarget();
    }

    /** Called immediately before Gson's ReflectiveTypeAdapterFactory reads declared fields. */
    public static void inspectClass(Class<?> type) {
        TARGET.set(type);
    }

    /** Called immediately before Gson's ReflectionHelper makes a member accessible. */
    public static void inspectAccessible(AccessibleObject object) {
        TARGET.set(object instanceof Member ? ((Member) object).getDeclaringClass() : null);
    }

    static boolean hasPublicCollectionTarget() {
        // These JDK types have public no-args constructors; no accessibility override is granted.
        Class<?> type = TARGET.get();
        return type == java.util.ArrayList.class || type == java.util.LinkedHashMap.class
            || type == java.util.HashMap.class;
    }

    static boolean hasConvertedTarget() {
        Class<?> type = TARGET.get();
        if (type == null) return false;
        ClassLoader loader = AccessController.doPrivileged((PrivilegedAction<ClassLoader>) type::getClassLoader);
        return loader instanceof DexClassLoader;
    }
}
