package com.github.catvod.utils;

import org.json.JSONArray;
import org.json.JSONObject;

public final class Json {
    private Json() {}
    public static JSONObject object(String value) { return new JSONObject(value); }
    public static JSONArray array(String value) { return new JSONArray(value); }
    public static String safeString(JSONObject object, String key) { return object == null ? "" : object.optString(key, ""); }
}
