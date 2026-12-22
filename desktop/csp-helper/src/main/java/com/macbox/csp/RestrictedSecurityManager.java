package com.macbox.csp;

import java.security.AccessController;
import java.security.Permission;
import java.security.PrivilegedAction;
import java.util.Set;

/** Java 17 last-resort permission gate for converted, explicitly authorized code. */
final class RestrictedSecurityManager extends SecurityManager {
    private static final Set<String> SAFE_PROPERTY_READS = Set.of(
            "file.encoding", "javax.net.debug", "com.sun.net.ssl.requireCloseNotify", "jsse.SSLEngine.acceptLargeFragments",
            "jdk.tls.client.enableStatusRequestExtension", "jdk.tls.server.enableStatusRequestExtension");
    private static final ThreadLocal<Boolean> INSPECTING = ThreadLocal.withInitial(() -> false);

    static boolean hasConvertedFrame(Class<?>[] frames) {
        if (INSPECTING.get()) return false;
        INSPECTING.set(true);
        try {
            for (Class<?> frame : frames) {
                ClassLoader loader = AccessController.doPrivileged((PrivilegedAction<ClassLoader>) frame::getClassLoader);
                if (loader instanceof DexClassLoader) return true;
            }
            return false;
        } finally {
            INSPECTING.remove();
        }
    }

    static boolean currentCallHasConvertedFrame() {
        SecurityManager installed = System.getSecurityManager();
        if (!(installed instanceof RestrictedSecurityManager)) return false;
        return hasConvertedFrame(((RestrictedSecurityManager) installed).getClassContext());
    }

    @Override
    public void checkAccess(ThreadGroup group) {
        if (hasConvertedFrame(getClassContext())) {
            throw new SecurityException("Android Spider capability denied: thread creation");
        }
        super.checkAccess(group);
    }

    private static boolean isJdkLambdaReflection() {
        boolean constructor = false;
        boolean declaredConstructors = false;
        for (StackTraceElement frame : new Throwable().getStackTrace()) {
            String type = frame.getClassName();
            if (type.equals("java.lang.reflect.Constructor") && frame.getMethodName().equals("setAccessible")) constructor = true;
            if (type.equals("java.lang.Class") && frame.getMethodName().equals("getDeclaredConstructors")) declaredConstructors = true;
            if (type.startsWith("java.lang.invoke.InnerClassLambdaMetafactory") && (constructor || declaredConstructors)) return true;
        }
        return false;
    }

    private static boolean isHelperTlsFactoryDefault() {
        for (StackTraceElement frame : new Throwable().getStackTrace()) {
            if (frame.getClassName().equals("javax.net.ssl.HttpsURLConnection")
                    && frame.getMethodName().equals("setDefaultSSLSocketFactory")) return true;
        }
        return false;
    }

    private static boolean isGsonConvertedMemberRead() {
        StackTraceElement[] frames = new Throwable().getStackTrace();
        for (int index = 0; index + 1 < frames.length; index += 1) {
            StackTraceElement caller = frames[index + 1];
            if (frames[index].getClassName().equals("java.lang.Class")
                    && frames[index].getMethodName().equals("getDeclaredFields")
                    && caller.getClassName().equals("com.google.gson.internal.bind.ReflectiveTypeAdapterFactory")
                    && caller.getMethodName().equals("getBoundFields")) return true;
            if (frames[index].getClassName().equals("java.lang.Class")
                    && frames[index].getMethodName().equals("getDeclaredConstructor")
                    && caller.getClassName().equals("com.google.gson.internal.ConstructorConstructor")
                    && caller.getMethodName().equals("newDefaultConstructor")) return true;
        }
        return false;
    }

    private static boolean isGsonPublicCollectionConstructorRead() {
        StackTraceElement[] frames = new Throwable().getStackTrace();
        for (int index = 0; index + 1 < frames.length; index += 1) {
            StackTraceElement caller = frames[index + 1];
            if (frames[index].getClassName().equals("java.lang.Class")
                    && frames[index].getMethodName().equals("getDeclaredConstructor")
                    && caller.getClassName().equals("com.google.gson.internal.ConstructorConstructor")
                    && caller.getMethodName().equals("newDefaultConstructor")) return true;
        }
        return false;
    }

    private static boolean isGsonConvertedMemberAccessibility() {
        StackTraceElement[] frames = new Throwable().getStackTrace();
        for (int index = 0; index + 1 < frames.length; index += 1) {
            StackTraceElement caller = frames[index + 1];
            if (frames[index].getClassName().equals("com.google.gson.internal.reflect.ReflectionHelper")
                    && frames[index].getMethodName().equals("makeAccessible")
                    && caller.getClassName().equals("com.google.gson.internal.bind.ReflectiveTypeAdapterFactory")
                    && caller.getMethodName().equals("getBoundFields")) return true;
            if (frames[index].getClassName().equals("com.google.gson.internal.reflect.ReflectionHelper")
                    && frames[index].getMethodName().equals("tryMakeAccessible")
                    && caller.getClassName().equals("com.google.gson.internal.ConstructorConstructor")
                    && caller.getMethodName().equals("newDefaultConstructor")) return true;
        }
        return false;
    }

    private static boolean isJdkSerializedNameAnnotationProxy() {
        boolean proxyDefinition = false;
        boolean proxyConstructor = false;
        for (StackTraceElement frame : new Throwable().getStackTrace()) {
            String type = frame.getClassName();
            if ((type.equals("jdk.internal.reflect.ClassDefiner") && frame.getMethodName().equals("defineClass"))
                    || type.startsWith("java.lang.reflect.Proxy$ProxyBuilder")) proxyDefinition = true;
            if (proxyDefinition && type.equals("java.lang.reflect.Proxy")
                    && frame.getMethodName().equals("newProxyInstance")) proxyConstructor = true;
            if (proxyConstructor && type.equals("sun.reflect.annotation.AnnotationParser$1")
                    && frame.getMethodName().equals("run")) return true;
        }
        return false;
    }

    private static boolean isJdkSerializedNameAnnotationProxyAccessibility() {
        boolean proxyAccessibility = false;
        boolean proxyConstructor = false;
        for (StackTraceElement frame : new Throwable().getStackTrace()) {
            String type = frame.getClassName();
            if (type.equals("java.lang.reflect.Proxy$ProxyBuilder$1") && frame.getMethodName().equals("run")) {
                proxyAccessibility = true;
            }
            if (proxyAccessibility && type.equals("java.lang.reflect.Proxy")
                    && frame.getMethodName().equals("newProxyInstance")) proxyConstructor = true;
            if (proxyConstructor && type.equals("sun.reflect.annotation.AnnotationParser$1")
                    && frame.getMethodName().equals("run")) return true;
        }
        return false;
    }

    private static boolean isJdkSerializedNameAnnotationProxyInstantiation() {
        boolean accessibilityCheck = false;
        boolean proxyConstructor = false;
        for (StackTraceElement frame : new Throwable().getStackTrace()) {
            String type = frame.getClassName();
            if (type.equals("java.lang.reflect.AccessibleObject")
                    && frame.getMethodName().equals("checkPermission")) accessibilityCheck = true;
            if (accessibilityCheck && type.equals("java.lang.reflect.Proxy")
                    && frame.getMethodName().equals("newProxyInstance")) proxyConstructor = true;
            if (proxyConstructor && type.equals("sun.reflect.annotation.AnnotationParser$1")
                    && frame.getMethodName().equals("run")) return true;
        }
        return false;
    }

    @Override
    public void checkPermission(Permission permission) {
        if (!hasConvertedFrame(getClassContext())) return;
        // Normal JVM bytecode linkage may require package access. Every capability
        // that can touch files, sockets, process state, native code or reflection
        // remains denied; HostBridge uses a trusted doPrivileged callback instead.
        if (permission instanceof RuntimePermission && permission.getName().startsWith("accessClassInPackage.")) return;
        // Charset detection reads this non-sensitive JDK property. Keep all other
        // properties (including user.home and credentials-bearing values) denied.
        if (permission instanceof java.util.PropertyPermission
                && SAFE_PROPERTY_READS.contains(permission.getName())
                && "read".equals(permission.getActions())) return;
        if (permission instanceof java.lang.reflect.ReflectPermission
                && "suppressAccessChecks".equals(permission.getName())
                && GsonSecurity.hasConvertedTarget() && isGsonConvertedMemberAccessibility()) return;
        if (permission instanceof java.lang.reflect.ReflectPermission
                && "suppressAccessChecks".equals(permission.getName())
                && GsonSecurity.hasConvertedSerializedNameAnnotation()
                && (isJdkSerializedNameAnnotationProxyAccessibility()
                    || isJdkSerializedNameAnnotationProxyInstantiation())) return;
        if (permission instanceof java.lang.reflect.ReflectPermission
                && "suppressAccessChecks".equals(permission.getName())
                && isJdkLambdaReflection()) return;
        if (permission instanceof RuntimePermission
                && "accessDeclaredMembers".equals(permission.getName())
                && GsonSecurity.hasConvertedTarget() && isGsonConvertedMemberRead()) return;
        // Gson also reflects on concrete JDK collections declared by converted models.
        // Permit only known public no-args constructor lookups, never fields or setAccessible.
        if (permission instanceof RuntimePermission
                && "accessDeclaredMembers".equals(permission.getName())
                && GsonSecurity.hasPublicCollectionTarget() && isGsonPublicCollectionConstructorRead()) return;
        if (permission instanceof RuntimePermission
                && "accessDeclaredMembers".equals(permission.getName())
                && isJdkLambdaReflection()) return;
        // CatVod's TLS facade installs a helper-process default. Actual sockets
        // remain denied and OkHttp ignores custom SSL factories in favor of HostBridge.
        if (permission instanceof RuntimePermission
                && "setFactory".equals(permission.getName())
                && isHelperTlsFactoryDefault()) return;
        // JDK annotation parsing may lazily define SerializedName's marker proxy.
        // The generated class implements only that host annotation; no arbitrary interface
        // or caller-selected classloader is permitted through this narrowly scoped path.
        if (permission instanceof RuntimePermission
                && "createClassLoader".equals(permission.getName())
                && GsonSecurity.hasConvertedSerializedNameAnnotation()
                && isJdkSerializedNameAnnotationProxy()) return;
        throw new SecurityException("Android Spider capability denied: " + permission.getClass().getSimpleName() + " " + permission.getName());
    }
}
