package com.macbox.csp;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintStream;
import java.security.AccessController;
import java.security.PrivilegedAction;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/** The sole host capability exposed to converted spider code. */
public final class HostBridge {
    public static final class Response {
        public final int status;
        public final Map<String, String> headers;
        public final byte[] body;
        public final String url;
        Response(int status, Map<String, String> headers, byte[] body, String url) {
            this.status = status;
            this.headers = headers;
            this.body = body;
            this.url = url;
        }
    }

    private static final Gson GSON = new Gson();
    private static final ConcurrentHashMap<String, CompletableFuture<Response>> PENDING = new ConcurrentHashMap<>();
    private static final AtomicLong IDS = new AtomicLong();
    private static PrintStream output;

    static final class GuardedOutputStream extends OutputStream {
        private final PrintStream original;
        GuardedOutputStream(PrintStream original) { this.original = original; }
        @Override public void write(int value) throws IOException { write(new byte[]{(byte) value}, 0, 1); }
        @Override public void write(byte[] bytes, int offset, int length) throws IOException {
            if (RestrictedSecurityManager.currentCallHasConvertedFrame()) return;
            original.write(bytes, offset, length);
        }
        @Override public void flush() throws IOException { original.flush(); }
    }

    private HostBridge() {}
    static void configure(PrintStream stream) { output = stream; }

    static void handleResponse(String line) {
        JsonObject message = JsonParser.parseString(line).getAsJsonObject();
        String id = message.get("id").getAsString();
        CompletableFuture<Response> pending = PENDING.remove(id);
        if (pending == null) return;
        if (!message.get("ok").getAsBoolean()) {
            pending.completeExceptionally(new IOException(message.get("error").getAsString()));
            return;
        }
        @SuppressWarnings("unchecked")
        Map<String, String> headers = GSON.fromJson(message.get("headers"), Map.class);
        byte[] body = Base64.getDecoder().decode(message.get("bodyBase64").getAsString());
        pending.complete(new Response(
            message.get("status").getAsInt(), headers, body, message.get("url").getAsString()
        ));
    }

    public static Response request(String url, String method, Map<String, String> headers, byte[] body) throws IOException {
        String id = "http-" + IDS.incrementAndGet();
        CompletableFuture<Response> pending = new CompletableFuture<>();
        PENDING.put(id, pending);
        JsonObject request = new JsonObject();
        request.addProperty("type", "httpRequest");
        request.addProperty("id", id);
        request.addProperty("url", url);
        request.addProperty("method", method);
        JsonObject encodedHeaders = new JsonObject();
        for (Map.Entry<String, String> entry : headers.entrySet()) encodedHeaders.addProperty(entry.getKey(), entry.getValue());
        request.add("headers", encodedHeaders);
        if (body != null) request.addProperty("bodyBase64", Base64.getEncoder().encodeToString(body));
        try {
            AccessController.doPrivileged((PrivilegedAction<Void>) () -> {
                synchronized (output) {
                    output.println(GSON.toJson(request));
                    output.flush();
                }
                return null;
            });
            return pending.get(30, TimeUnit.SECONDS);
        } catch (Exception error) {
            PENDING.remove(id);
            if (error.getCause() instanceof IOException) throw (IOException) error.getCause();
            throw new IOException("Host network bridge failed", error);
        }
    }
}
