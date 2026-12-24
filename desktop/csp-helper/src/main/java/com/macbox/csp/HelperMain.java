package com.macbox.csp;

import android.app.Application;
import android.content.Context;
import com.github.catvod.crawler.Spider;
import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.googlecode.d2j.dex.Dex2jar;
import com.googlecode.d2j.dex.DexExceptionHandler;
import com.googlecode.d2j.node.DexMethodNode;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.MethodTooLargeException;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.lang.reflect.Method;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.jar.JarEntry;
import java.util.jar.JarOutputStream;

public final class HelperMain {
    private static final Gson GSON = new Gson();
    private static final PrintStream OUTPUT = System.out;
    private static boolean invoked;

    private HelperMain() {}

    public static void main(String[] args) throws Exception {
        System.setProperty("java.awt.headless", "true");
        // Initialize JDK regex/TLS providers before converted code enters the stack.
        // Their privileged provider/property setup must not require new Spider rights.
        java.util.regex.Pattern.compile(".").pattern();
        java.util.Calendar.getInstance();
        new java.text.SimpleDateFormat("yyyy-MM-dd").format(new java.util.Date(0));
        javax.net.ssl.SSLSocketFactory.getDefault();
        try (java.net.Socket socket = javax.net.ssl.SSLSocketFactory.getDefault().createSocket()) {
            // An unconnected socket initializes TLS defaults without any network I/O.
        }
        javax.net.ssl.SSLContext.getDefault().createSSLEngine();
        javax.net.ssl.SSLContext freshTls = javax.net.ssl.SSLContext.getInstance("TLS");
        freshTls.init(null, null, null);
        freshTls.getSocketFactory();
        // Initialize Gson's model adapter and runtime annotation parser before converted code.
        GSON.toJson(new GsonWarmup());
        HostBridge.configure(OUTPUT);
        System.setOut(new PrintStream(new HostBridge.GuardedOutputStream(OUTPUT), true, StandardCharsets.UTF_8));
        System.setSecurityManager(new RestrictedSecurityManager());
        BufferedReader reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = reader.readLine()) != null) {
            JsonObject message = JsonParser.parseString(line).getAsJsonObject();
            String type = message.get("type").getAsString();
            if ("httpResponse".equals(type)) {
                HostBridge.handleResponse(line);
            } else if ("invoke".equals(type) && !invoked) {
                invoked = true;
                Thread worker = new Thread(() -> execute(message), "macbox-csp-invocation");
                worker.setDaemon(false);
                worker.start();
            } else {
                emitError("operation", "Unsupported or duplicate helper request");
            }
        }
    }

    private static void execute(JsonObject invocation) {
        Spider spider = null;
        DexClassLoader loader = null;
        try {
            Path input = Path.of(invocation.get("jarPath").getAsString()).toAbsolutePath().normalize();
            Path output = input.resolveSibling("converted.jar");
            int dexVersion = inspectJar(input);
            if (dexVersion > 41) {
                throw new IllegalArgumentException("DEX version is newer than the supported 041 format");
            }
            Dex2jar converter = Dex2jar.from(input.toFile());
            converter.withExceptionHandler(new ConversionErrors()).skipDebug(true).to(output);
            if (!Files.isRegularFile(output) || Files.size(output) == 0) throw new IllegalArgumentException("DEX conversion produced no classes");
            Path verified = computeStackMaps(output);
            loader = new DexClassLoader(new URL[]{verified.toUri().toURL()}, HelperMain.class.getClassLoader());
            Application application = new Application();
            invokeInit(loader, application);
            Class<?> type = loader.loadClass("com.github.catvod.spider." + invocation.get("className").getAsString());
            if (type.getClassLoader() != loader || !Spider.class.isAssignableFrom(type)) {
                throw new IllegalArgumentException("Requested csp_ class is not a CatVod Spider");
            }
            spider = (Spider) type.getDeclaredConstructor().newInstance();
            spider.siteKey = invocation.get("siteId").getAsString();
            spider.init(application, invocation.get("ext").getAsString());
            String value = invoke(spider, invocation.get("method").getAsString(), invocation.getAsJsonArray("args"));
            // Let the host distinguish a missing optional home from a failed
            // bridge request. All required operations reject empty results.
            emitResult("operation", value == null ? "" : value);
        } catch (Throwable error) {
            emitError("operation", publicMessage(error));
        } finally {
            if (spider != null) {
                try { spider.close(); } catch (Throwable ignored) {}
            }
            if (loader != null) {
                try { loader.close(); } catch (Throwable ignored) {}
            }
        }
    }

    private static final class ConversionErrors implements DexExceptionHandler {
        @Override public void handleFileException(Exception error) {
            throw new IllegalArgumentException("DEX 转换失败: " + error.getClass().getSimpleName());
        }

        @Override public void handleMethodTranslateException(com.googlecode.d2j.Method method, DexMethodNode node,
                                                             MethodVisitor code, Exception error) {
            // dex2jar clears an oversized method before invoking this hook. Leave
            // unrelated methods usable, but never return a fabricated result.
            if (!(error instanceof MethodTooLargeException)) {
                handleFileException(error);
                return;
            }
            code.visitTypeInsn(Opcodes.NEW, "java/lang/UnsupportedOperationException");
            code.visitInsn(Opcodes.DUP);
            code.visitLdcInsn("DEX 转换失败: MethodTooLargeException");
            code.visitMethodInsn(Opcodes.INVOKESPECIAL, "java/lang/UnsupportedOperationException", "<init>", "(Ljava/lang/String;)V", false);
            code.visitInsn(Opcodes.ATHROW);
        }
    }

    private static Path computeStackMaps(Path converted) throws Exception {
        Path verified = converted.resolveSibling("verified.jar");
        Map<String, byte[]> convertedClasses = new HashMap<>();
        try (ZipFile zip = new ZipFile(converted.toFile())) {
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                if (entry.getName().endsWith(".class")) {
                    byte[] bytes = zip.getInputStream(entry).readAllBytes();
                    convertedClasses.put(new ClassReader(bytes).getClassName(), bytes);
                }
            }
        }
        try (ZipFile zip = new ZipFile(converted.toFile()); JarOutputStream output = new JarOutputStream(Files.newOutputStream(verified))) {
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                if (entry.isDirectory()) continue;
                byte[] bytes = zip.getInputStream(entry).readAllBytes();
                if (entry.getName().endsWith(".class")) {
                    ClassReader reader = new ClassReader(bytes);
                    ClassWriter writer = new ClassWriter(ClassWriter.COMPUTE_FRAMES) {
                        @Override protected String getCommonSuperClass(String first, String second) {
                            return commonSuperClass(convertedClasses, first, second);
                        }
                    };
                    reader.accept(new ClassVisitor(Opcodes.ASM9, writer) {
                        @Override public void visit(int version, int access, String name, String signature, String superName, String[] interfaces) {
                            super.visit(Opcodes.V1_7, access, name, signature, superName, interfaces);
                        }
                    }, 0);
                    bytes = writer.toByteArray();
                }
                output.putNextEntry(new JarEntry(entry.getName()));
                output.write(bytes);
                output.closeEntry();
            }
        }
        return verified;
    }

    private static String commonSuperClass(Map<String, byte[]> classes, String first, String second) {
        Map<String, String> lineage = new LinkedHashMap<>();
        String current = first;
        while (current != null && !lineage.containsKey(current)) {
            lineage.put(current, current);
            current = superName(classes, current);
        }
        current = second;
        while (current != null) {
            if (lineage.containsKey(current)) return current;
            current = superName(classes, current);
        }
        return "java/lang/Object";
    }

    private static String superName(Map<String, byte[]> classes, String name) {
        byte[] converted = classes.get(name);
        if (converted != null) return new ClassReader(converted).getSuperName();
        try {
            Class<?> type = Class.forName(name.replace('/', '.'), false, HelperMain.class.getClassLoader());
            Class<?> parent = type.getSuperclass();
            return parent == null ? null : parent.getName().replace('.', '/');
        } catch (Throwable unavailableType) {
            return null;
        }
    }

    private static int inspectJar(Path input) throws Exception {
        try (ZipFile zip = new ZipFile(input.toFile())) {
            Enumeration<? extends ZipEntry> entries = zip.entries();
            int version = 0;
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String name = entry.getName();
                if (name.endsWith(".so")) throw new IllegalArgumentException("Native Android libraries are not supported");
                if (name.matches("classes[0-9]*\\.dex")) {
                    byte[] magic = zip.getInputStream(entry).readNBytes(8);
                    if (magic.length != 8 || magic[0] != 'd' || magic[1] != 'e' || magic[2] != 'x' || magic[3] != '\n' || magic[7] != 0) {
                        throw new IllegalArgumentException("Invalid DEX header");
                    }
                    version = Math.max(version, Integer.parseInt(new String(magic, 4, 3, StandardCharsets.US_ASCII)));
                }
            }
            if (version < 35) throw new IllegalArgumentException("JAR does not contain a supported classes.dex");
            return version;
        }
    }

    private static void invokeInit(DexClassLoader loader, Application application) throws Exception {
        try {
            Class<?> init = loader.loadClass("com.github.catvod.spider.Init");
            Method method = init.getMethod("init", Context.class);
            method.invoke(null, application);
        } catch (ClassNotFoundException ignored) {
        } catch (java.lang.reflect.InvocationTargetException error) {
            if (!missingAndroidFramework(error) && !deniedOptionalBackgroundInit(error)) throw error;
        } catch (NoClassDefFoundError error) {
            if (!missingAndroidFramework(error)) throw error;
        }
    }

    private static boolean deniedOptionalBackgroundInit(Throwable error) {
        Throwable cause = error;
        while (cause != null) {
            if (cause instanceof SecurityException
                    && "Android Spider capability denied: thread creation".equals(cause.getMessage())) return true;
            cause = cause.getCause();
        }
        return false;
    }

    private static boolean missingAndroidFramework(Throwable error) {
        Throwable cause = error;
        while (cause != null) {
            if (cause instanceof ClassNotFoundException || cause instanceof NoClassDefFoundError) return true;
            cause = cause.getCause();
        }
        return false;
    }

    private static String invoke(Spider spider, String method, JsonArray args) throws Exception {
        switch (method) {
            case "home": return spider.homeContent(args.get(0).getAsBoolean());
            case "homeVod": return spider.homeVideoContent();
            case "category": {
                HashMap<String, String> extend = new HashMap<>();
                JsonObject source = args.get(3).getAsJsonObject();
                for (String key : source.keySet()) extend.put(key, source.get(key).getAsString());
                return spider.categoryContent(args.get(0).getAsString(), args.get(1).getAsString(), args.get(2).getAsBoolean(), extend);
            }
            case "detail": {
                List<String> ids = new ArrayList<>();
                for (JsonArray array : new JsonArray[]{args.get(0).getAsJsonArray()}) {
                    array.forEach(value -> ids.add(value.getAsString()));
                }
                return spider.detailContent(ids);
            }
            case "search": return spider.searchContent(args.get(0).getAsString(), args.get(1).getAsBoolean(), args.get(2).getAsString());
            case "play": {
                List<String> flags = new ArrayList<>();
                args.get(2).getAsJsonArray().forEach(value -> flags.add(value.getAsString()));
                return spider.playerContent(args.get(0).getAsString(), args.get(1).getAsString(), flags);
            }
            default: throw new IllegalArgumentException("Unknown Spider method");
        }
    }

    private static String publicMessage(Throwable error) {
        Throwable cause = error;
        while (cause.getCause() != null && cause.getCause() != cause) cause = cause.getCause();
        String message = cause.getMessage();
        StringBuilder result = new StringBuilder();
        result.append(cause.getClass().getSimpleName());
        if (message != null) result.append(": ").append(message);
        // De-identified call-site frames (class/method/line only) so the audit can
        // tell a Spider's own bug from a missing shim or a converter fault without
        // ever retaining URLs, credentials or local paths.
        String frames = relevantFrames(cause);
        if (!frames.isEmpty()) result.append(" @ ").append(frames);
        String out = result.toString();
        return out.length() > 300 ? out.substring(0, 300) : out;
    }

    private static String relevantFrames(Throwable cause) {
        StringBuilder frames = new StringBuilder();
        int count = 0;
        for (StackTraceElement frame : cause.getStackTrace()) {
            String type = frame.getClassName();
            if (isFramework(type)) continue;
            if (count > 0) frames.append(" <- ");
            frames.append(type).append('.').append(frame.getMethodName());
            if (frame.getLineNumber() > 0) frames.append(':').append(frame.getLineNumber());
            count += 1;
            if (count >= 3) break;
        }
        return frames.toString();
    }

    private static boolean isFramework(String type) {
        return type.startsWith("java.") || type.startsWith("javax.") || type.startsWith("jdk.")
            || type.startsWith("sun.") || type.startsWith("com.macbox.csp.")
            || type.startsWith("com.googlecode.d2j.") || type.startsWith("org.objectweb.asm.")
            || type.startsWith("com.github.catvod.crawler.") || type.startsWith("com.github.catvod.net.")
            || type.startsWith("com.github.catvod.utils.") || type.startsWith("com.google.gson.");
    }

    private static void emitResult(String id, String value) {
        JsonObject result = new JsonObject();
        result.addProperty("type", "result");
        result.addProperty("id", id);
        result.addProperty("value", value);
        synchronized (OUTPUT) { OUTPUT.println(GSON.toJson(result)); OUTPUT.flush(); }
    }

    private static void emitError(String id, String message) {
        JsonObject result = new JsonObject();
        result.addProperty("type", "result");
        result.addProperty("id", id);
        result.addProperty("error", message);
        synchronized (OUTPUT) { OUTPUT.println(GSON.toJson(result)); OUTPUT.flush(); }
    }

    private static final class GsonWarmup {
        @com.google.gson.annotations.SerializedName("warmup")
        private String value;
    }
}
