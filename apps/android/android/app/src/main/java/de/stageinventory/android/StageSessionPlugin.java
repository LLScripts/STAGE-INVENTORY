package de.stageinventory.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.text.TextUtils;
import android.util.Base64;
import android.webkit.CookieManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;

@CapacitorPlugin(name = "StageSession")
public class StageSessionPlugin extends Plugin {
    private static final String ACCESS = "__Host-stage_access";
    private static final String REFRESH = "__Host-stage_refresh";
    private static final Set<String> PATHS = new HashSet<>(Arrays.asList("/auth/login", "/auth/totp/verify", "/auth/refresh", "/auth/logout", "/auth/password"));
    private static final String EXPIRED = "=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private SharedPreferences credentials;
    private String origin;
    private String refresh;

    @Override
    public void load() {
        origin = ((MainActivity) getActivity()).origin();
        credentials = getContext().getSharedPreferences("stage_sessions", Context.MODE_PRIVATE);
    }

    static String token(String headers, String name) {
        if (headers == null) return null;
        String prefix = name + "=";
        for (String item : headers.split(";")) {
            String value = item.trim();
            if (value.startsWith(prefix)) {
                String raw = value.substring(prefix.length());
                return raw.matches("[A-Za-z0-9_-]{43}") ? raw : null;
            }
        }
        return null;
    }

    static boolean remembered(String cookie) {
        return cookie.toLowerCase(Locale.ROOT).matches("(?s).*;\\s*(expires|max-age)\\s*=.*");
    }

    private String readRefresh() {
        if (refresh != null) return refresh;
        String saved = credentials.getString(origin, null);
        if (saved == null) return null;
        try {
            String decoded = new String(SecureSettings.open(Base64.decode(saved, Base64.NO_WRAP), "session/" + origin), StandardCharsets.UTF_8);
            return decoded.matches("[A-Za-z0-9_-]{43}") ? decoded : null;
        } catch (Exception issue) {
            return null;
        }
    }

    private void saveRefresh(String value, boolean persist) throws Exception {
        SharedPreferences.Editor change = credentials.edit();
        if (value == null || !persist) change.remove(origin);
        else change.putString(origin, Base64.encodeToString(SecureSettings.seal(value.getBytes(StandardCharsets.UTF_8), "session/" + origin), Base64.NO_WRAP));
        if (!change.commit()) throw new IllegalStateException();
        refresh = value;
    }

    private void updateWebCookies(String access) throws Exception {
        List<String> updates = new ArrayList<>();
        updates.add(REFRESH + EXPIRED);
        if (access != null) updates.add(access);
        CountDownLatch applied = new CountDownLatch(updates.size());
        AtomicBoolean accepted = new AtomicBoolean(true);
        getActivity().runOnUiThread(() -> {
            for (String cookie : updates) CookieManager.getInstance().setCookie(origin, cookie, saved -> {
                if (!saved && cookie.startsWith(ACCESS + "=")) accepted.set(false);
                applied.countDown();
            });
        });
        if (!applied.await(5, TimeUnit.SECONDS) || !accepted.get()) throw new IllegalStateException();
    }

    private static String body(HttpsURLConnection connection, int status) throws IOException {
        InputStream input = status < 400 ? connection.getInputStream() : connection.getErrorStream();
        if (input == null) return "";
        try (input; var data = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            for (int length; (length = input.read(chunk)) != -1; ) {
                if (data.size() + length > 128_000) throw new IOException("Antwort überschreitet das Limit.");
                data.write(chunk, 0, length);
            }
            return new String(data.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    @PluginMethod
    public void request(PluginCall call) {
        String path = call.getString("path", "");
        String payload = call.getString("body", "");
        if (!PATHS.contains(path) || payload.length() > 4096) { call.reject("Ungültige Anmeldeanfrage.", "INVALID_INPUT"); return; }
        executor.execute(() -> exchange(call, path, payload));
    }

    private void exchange(PluginCall call, String path, String payload) {
        HttpsURLConnection http = null;
        try {
            String address = origin + "/api/v1" + path;
            http = (HttpsURLConnection) new URL(address).openConnection();
            http.setInstanceFollowRedirects(false);
            http.setConnectTimeout(10000);
            http.setReadTimeout(15000);
            http.setRequestMethod("POST");
            http.setRequestProperty("Origin", origin);
            http.setRequestProperty("Accept", "application/json");
            http.setRequestProperty("User-Agent", "STAGE INVENTORY Android");
            String former = CookieManager.getInstance().getCookie(origin);
            String access = token(former, ACCESS);
            String currentRefresh = readRefresh();
            if (currentRefresh == null) currentRefresh = token(former, REFRESH);
            List<String> cookies = new ArrayList<>();
            if (access != null) cookies.add(ACCESS + "=" + access);
            if (currentRefresh != null) cookies.add(REFRESH + "=" + currentRefresh);
            if (!cookies.isEmpty()) http.setRequestProperty("Cookie", TextUtils.join("; ", cookies));
            if (!payload.isEmpty()) {
                byte[] data = payload.getBytes(StandardCharsets.UTF_8);
                http.setRequestProperty("Content-Type", "application/json");
                http.setFixedLengthStreamingMode(data.length);
                http.setDoOutput(true);
                try (var output = http.getOutputStream()) { output.write(data); }
            }
            int status = http.getResponseCode();
            if (status < 200 || status >= 600 || (status >= 300 && status < 400)) {
                call.reject("Ungültige Serverantwort bei der Anmeldung.", "AUTH_TRANSPORT");
                return;
            }
            String newAccess = null;
            for (var header : http.getHeaderFields().entrySet()) {
                if (!"Set-Cookie".equalsIgnoreCase(header.getKey())) continue;
                for (String cookie : header.getValue()) {
                    if (cookie.startsWith(ACCESS + "=")) newAccess = cookie;
                    if (cookie.startsWith(REFRESH + "=")) saveRefresh(token(cookie, REFRESH), remembered(cookie));
                }
            }
            if (path.equals("/auth/refresh") && status == 401) {
                saveRefresh(null, false);
                newAccess = ACCESS + EXPIRED;
            }
            if (newAccess != null || token(former, REFRESH) != null) updateWebCookies(newAccess);
            call.resolve(new JSObject().put("status", status).put("body", status == 204 ? "" : body(http, status)));
        } catch (IOException issue) {
            call.reject("Die Verbindung zum Server ist unterbrochen.", "NETWORK");
        } catch (Exception issue) {
            call.reject("Die Gerätesitzung konnte nicht sicher gespeichert werden.", "AUTH_STORAGE");
        } finally { if (http != null) http.disconnect(); }
    }

    @Override
    protected void handleOnDestroy() { executor.shutdown(); }
}
