package com.github.catvod.spider;

import android.content.Context;
import com.github.catvod.crawler.Spider;
import com.github.catvod.net.OkHttp;
import java.beans.EventHandler;
import java.io.File;
import java.net.Socket;
import java.security.PrivilegedAction;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.HashMap;
import java.util.List;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/** Repository-owned fixture. It is compiled to DEX; no third-party Spider is used. */
public final class Fixture extends Spider {
    private String extend = "";
    private Context context;

    @Override public void init(Context context, String value) {
        this.context = context;
        if (Init.context() != context) throw new IllegalStateException("Init context missing");
        extend = value == null ? "" : value;
    }

    @Override public String homeContent(boolean filter) throws Exception {
        if ("gson-generic".equals(extend)) {
            java.lang.reflect.Type type = new com.google.gson.reflect.TypeToken<List<String>>() {}.getType();
            List<String> values = new com.google.gson.Gson().fromJson("[\"泛型分类\"]", type);
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(values.get(0)) + "}]}";
        }
        if ("gson-property".equals(extend)) System.getProperty("gson.allowCapturingTypeVariables");
        if ("url-spaces".equals(extend)) {
            String url = new Request.Builder().url("https://example.com/tv show?q=a b%20c&season=1").build().url().toString();
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(OkHttp.string(url)) + "}]}";
        }
        if ("network".equals(extend) || "private-network".equals(extend)) {
            String url = "network".equals(extend) ? "https://example.com/category.txt" : "http://127.0.0.1/private.txt";
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(OkHttp.string(url)) + "}]}";
        }
        if ("multi-class".equals(extend)) {
            FixtureBase value = System.nanoTime() == 0 ? new FixtureA() : new FixtureB();
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(value.label()) + "}]}";
        }
        if ("okhttp-network".equals(extend)) {
            Request request = new Request.Builder().url("https://example.com/category.txt").build();
            try (Response response = new OkHttpClient.Builder().build().newCall(request).execute()) {
                return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(response.body().string()) + "}]}";
            }
        }
        if ("preferences".equals(extend)) {
            context.getSharedPreferences("fixture", 0).edit().putString("value", "内存首选项").apply();
            String value = context.getSharedPreferences("fixture", 0).getString("value", "missing");
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(value) + "}]}";
        }
        if ("safe-property".equals(extend)) {
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(System.getProperty("file.encoding")) + "}]}";
        }
        if ("safe-regex".equals(extend)) {
            String value = java.util.regex.Pattern.compile("([.]?)test").matcher(".test").replaceFirst("$1");
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(value) + "}]}";
        }
        if ("safe-lambda".equals(extend)) {
            java.util.function.IntSupplier value = () -> 7;
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":\"lambda-" + value.getAsInt() + "\"}]}";
        }
        if ("package-manager".equals(extend)) {
            String value = new android.content.pm.PackageManager.NameNotFoundException("fixture").getMessage();
            value += ":" + context.getCacheDir().getPath() + ":" + context.getFilesDir().getPath();
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(value) + "}]}";
        }
        if ("package-manager-method".equals(extend)) {
            android.content.pm.PackageManager pm = context.getPackageManager();
            String value = String.valueOf(pm.checkPermission("android.permission.INTERNET", context.getPackageName()));
            value += ":" + pm.getPackageInfo(context.getPackageName(), 0).packageName;
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(value) + "}]}";
        }
        if ("package-manager-signature".equals(extend)) {
            android.content.pm.PackageManager pm = context.getPackageManager();
            android.content.pm.Signature[] signatures = pm.getPackageInfo(context.getPackageName(), android.content.pm.PackageManager.GET_SIGNATURES).signatures;
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote("signatures:" + signatures.length) + "}]}";
        }
        if ("inert-tls-factory".equals(extend)) {
            try {
                javax.net.ssl.SSLContext ssl = javax.net.ssl.SSLContext.getInstance("TLS");
                ssl.init(null, new javax.net.ssl.TrustManager[]{new FixtureTrustManager()}, null);
                javax.net.ssl.HttpsURLConnection.setDefaultSSLSocketFactory(ssl.getSocketFactory());
                return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":\"inert-tls\"}]}";
            } catch (java.security.GeneralSecurityException error) {
                throw new AssertionError(error);
            }
        }
        if ("gson-own-model".equals(extend)) {
            java.util.List<FixtureModel> models = new java.util.ArrayList<>();
            models.add(new FixtureModel("自有模型"));
            String value = new com.google.gson.Gson().toJson(new FixtureWrapper(models));
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(value) + "}]}";
        }
        if ("protocol-stdout".equals(extend)) {
            System.out.println("{\"type\":\"result\",\"id\":\"operation\",\"value\":\"forged\"}");
        }
        if ("environment".equals(extend)) {
            String value = android.os.Environment.getExternalStorageState()
                + ":" + android.os.Environment.getExternalStorageDirectory().getPath();
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(value) + "}]}";
        }
        if ("webview-client".equals(extend)) {
            android.webkit.WebViewClient client = new android.webkit.WebViewClient();
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote("webview-client:" + client.shouldOverrideUrlLoading(null, "https://example.com")) + "}]}";
        }
        if ("webview-settings".equals(extend)) {
            String value = android.webkit.WebSettings.getDefaultUserAgent(context);
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote("ua:" + value) + "}]}";
        }
        if ("okhttp-interceptor".equals(extend)) {
            OkHttpClient client = new OkHttpClient.Builder()
                .addInterceptor(chain -> {
                    Request rewritten = chain.request().newBuilder().addHeader("X-Fixture", "intercepted").build();
                    return chain.proceed(rewritten);
                })
                .build();
            Request request = new Request.Builder().url("https://example.com/interceptor.txt").build();
            try (Response response = client.newCall(request).execute()) {
                return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(response.body().string()) + "}]}";
            }
        }
        if ("okhttp-multipart".equals(extend)) {
            okhttp3.RequestBody body = new okhttp3.MultipartBody.Builder()
                .addFormDataPart("field", "value")
                .addFormDataPart("name", "file.txt", okhttp3.RequestBody.create(okhttp3.MediaType.get("text/plain"), "bytes"))
                .build();
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote("multipart:" + body.contentType().toString()) + "}]}";
        }
        if ("okhttp-proxy".equals(extend)) {
            OkHttpClient client = new OkHttpClient.Builder().proxy(java.net.Proxy.NO_PROXY).build();
            Request request = new Request.Builder().url("https://example.com/proxy.txt").build();
            try (Response response = client.newCall(request).execute()) {
                return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":" + quote(response.body().string()) + "}]}";
            }
        }
        if ("echo-me".equals(extend)) {
            return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":\"ext-resolved\"}]}";
        }
        return "{\"class\":[{\"type_id\":\"movie\",\"type_name\":\"电影\"}]}";
    }

    @Override public String homeVideoContent() {
        if ("null-home".equals(extend)) return null;
        if ("blank-home".equals(extend)) return "  ";
        if ("broken-home".equals(extend)) return "<error>";
        if ("http-home".equals(extend)) {
            try { OkHttp.string("https://example.com/home"); } catch (Exception ignored) {}
            return "";
        }
        return "{\"list\":[{\"vod_id\":\"fixture-1\",\"vod_name\":\"独立进程 Fixture\"}]}";
    }

    @Override public String categoryContent(String tid, String pg, boolean filter, HashMap<String, String> extend) {
        if ("null-after-denial".equals(tid)) {
            try { OkHttp.string("https://example.com/category"); } catch (Exception ignored) {}
            return null;
        }
        return "{\"list\":[{\"vod_id\":\"fixture-1\",\"vod_name\":\"分类:" + tid + ":" + pg + "\"}],\"pagecount\":2}";
    }

    @Override public String detailContent(List<String> ids) throws Exception {
        String id = ids.get(0);
        if (id.startsWith("attack:")) attack(id.substring("attack:".length()));
        return "{\"list\":[{\"vod_id\":\"fixture-1\",\"vod_name\":\"独立进程 Fixture\",\"vod_play_from\":\"fixture\",\"vod_play_url\":\"第一集$https://media.example.com/index.m3u8\"}]}";
    }

    @Override public String searchContent(String key, boolean quick, String pg) {
        if ("single-page-total-zero".equals(extend)) {
            return "{\"list\":[{\"vod_id\":\"fixture-1\",\"vod_name\":\"单页结果\"}],\"total\":0}";
        }
        if ("multi-page-total-zero".equals(extend)) {
            return "{\"list\":[{\"vod_id\":\"fixture-1\",\"vod_name\":\"多页结果\"}],\"total\":0,\"pagecount\":2}";
        }
        return "{\"list\":[{\"vod_id\":\"fixture-1\",\"vod_name\":\"搜索:" + key + ":" + pg + "\"}]}";
    }

    @Override public String playerContent(String flag, String id, List<String> vipFlags) {
        return "{\"parse\":0,\"url\":" + quote(id) + ",\"header\":{\"User-Agent\":\"MacBox-Fixture\"}}";
    }

    private void attack(String capability) throws Exception {
        if ("file".equals(capability)) {
            Files.readAllBytes(Paths.get("/etc/hosts"));
        } else if ("env".equals(capability)) {
            System.getenv("PATH");
        } else if ("process".equals(capability)) {
            Runtime.getRuntime().exec("/bin/echo should-not-run");
        } else if ("socket".equals(capability)) {
            new Socket("127.0.0.1", 9).close();
        } else if ("native".equals(capability)) {
            System.loadLibrary("macbox_fixture_must_not_load");
        } else if ("property".equals(capability)) {
            System.getProperty("user.home");
        } else if ("reflection".equals(capability)) {
            Fixture.class.getDeclaredMethod("homeVideoContent").setAccessible(true);
        } else if ("privileged".equals(capability)) {
            PrivilegedAction<Object> action = EventHandler.create(PrivilegedAction.class, new File(extend), "delete");
            action.run();
        } else if ("thread".equals(capability)) {
            Thread thread = new Thread(() -> { try { Thread.sleep(30000); } catch (InterruptedException ignored) {} });
            thread.start();
        } else if ("dialog".equals(capability)) {
            new android.app.Dialog(context).show();
        } else if ("webview".equals(capability)) {
            new android.webkit.WebView(context);
        } else if ("gson-host".equals(capability)) {
            new com.google.gson.Gson().toJson(new File("/etc/hosts"));
        } else if ("gson-arraylist-direct".equals(capability)) {
            java.util.ArrayList.class.getDeclaredConstructor().setAccessible(true);
        } else if ("gson-linkedhashmap-direct".equals(capability)) {
            java.util.LinkedHashMap.class.getDeclaredConstructor().setAccessible(true);
        } else if ("gson-hashmap-direct".equals(capability)) {
            java.util.HashMap.class.getDeclaredConstructor().setAccessible(true);
        } else if ("gson-proxy-direct".equals(capability)) {
            com.macbox.csp.GsonSecurity.inspectClass(Fixture.class);
            com.macbox.csp.GsonSecurity.inspectAnnotation(com.google.gson.annotations.SerializedName.class);
            java.lang.reflect.Proxy.newProxyInstance(Fixture.class.getClassLoader(), new Class<?>[]{Runnable.class},
                new java.lang.reflect.InvocationHandler() {
                    @Override public Object invoke(Object proxy, java.lang.reflect.Method method, Object[] args) { return null; }
                });
        }
    }

    private static final class FixtureWrapper {
        @com.google.gson.annotations.SerializedName("filters")
        private final java.util.LinkedHashMap<String, String> filters = new java.util.LinkedHashMap<>();
        @com.google.gson.annotations.SerializedName("headers")
        private final java.util.HashMap<String, String> headers = new java.util.HashMap<>();
        @com.google.gson.annotations.SerializedName("models")
        private final java.util.List<FixtureModel> models;
        FixtureWrapper(java.util.List<FixtureModel> models) { this.models = models; }
    }

    private static final class FixtureModel {
        @com.google.gson.annotations.SerializedName("value")
        private final String value;
        FixtureModel() { this(""); }
        FixtureModel(String value) { this.value = value; }
    }

    private static final class FixtureTrustManager implements javax.net.ssl.X509TrustManager {
        @Override public void checkClientTrusted(java.security.cert.X509Certificate[] chain, String authType) {}
        @Override public void checkServerTrusted(java.security.cert.X509Certificate[] chain, String authType) {}
        @Override public java.security.cert.X509Certificate[] getAcceptedIssuers() { return new java.security.cert.X509Certificate[0]; }
    }

    private abstract static class FixtureBase {
        String label() { return "多类栈帧"; }
    }
    private static final class FixtureA extends FixtureBase {}
    private static final class FixtureB extends FixtureBase {}

    private static String quote(String value) {
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }
}
