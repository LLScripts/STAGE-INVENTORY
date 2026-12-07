package de.stageinventory.android;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.provider.Settings;
import android.webkit.CookieManager;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.net.URL;
import java.security.MessageDigest;
import javax.net.ssl.HttpsURLConnection;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import androidx.activity.result.ActivityResult;

@CapacitorPlugin(name = "StageDevice")
public class StageDevicePlugin extends Plugin {
    @PluginMethod
    public void scan(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        if (!activity.unlocked()) { call.reject("Entsperre zuerst die App."); return; }
        Intent intent = new Intent(activity, ScannerActivity.class)
            .putExtra("continuous", call.getBoolean("continuous", false))
            .putExtra("sound", call.getBoolean("sound", false))
            .putExtra("vibration", call.getBoolean("vibration", false))
            .putExtra("receiver", new ResultReceiver(new Handler(Looper.getMainLooper())) {
                @Override
                protected void onReceiveResult(int code, Bundle data) {
                    if (code == 1) notifyListeners("barcode", new JSObject().put("value", data.getString("value")));
                }
            });
        startActivityForResult(call, intent, "scanFinished");
    }

    @ActivityCallback
    private void scanFinished(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getData() != null && result.getData().hasExtra("error")) {
            call.reject(result.getData().getStringExtra("error"));
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void settings(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        if (!activity.unlocked()) { call.reject("Entsperre zuerst die App."); return; }
        call.resolve();
        activity.runOnUiThread(activity::openSettings);
    }

    @PluginMethod
    public void capabilities(PluginCall call) {
        call.resolve(new JSObject().put("push", BuildConfig.STAGE_PUSH).put("versionCode", BuildConfig.VERSION_CODE));
    }

    @PluginMethod
    public void installUpdate(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        String hash = call.getString("sha256", "");
        int size = call.getInt("size", 0);
        int version = call.getInt("versionCode", 0);
        if (!activity.unlocked() || !hash.matches("[a-f0-9]{64}") || size < 1 || size > 300_000_000
            || version <= BuildConfig.VERSION_CODE) {
            call.reject("Die Update-Angaben sind ungültig.");
            return;
        }
        if (android.os.Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName())));
            call.reject("Erlaube die App-Installation in den Android-Einstellungen und starte den Download erneut.");
            return;
        }
        new Thread(() -> {
            File artifact = null;
            HttpsURLConnection http = null;
            try {
                String address = activity.origin() + "/api/v1/releases/files/StageInventory-Android.apk";
                http = (HttpsURLConnection) new URL(address).openConnection();
                http.setInstanceFollowRedirects(false);
                http.setConnectTimeout(15000);
                http.setReadTimeout(30000);
                String cookie = CookieManager.getInstance().getCookie(address);
                if (cookie != null) http.setRequestProperty("Cookie", cookie);
                if (http.getResponseCode() != 200) throw new IllegalStateException();
                File updates = new File(activity.getCacheDir(), "updates");
                if (!updates.isDirectory() && !updates.mkdirs()) throw new IllegalStateException();
                artifact = File.createTempFile("stage-", ".apk", updates);
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                int received = 0;
                try (var input = http.getInputStream(); var output = new FileOutputStream(artifact)) {
                    byte[] bytes = new byte[65536];
                    for (int length; (length = input.read(bytes)) != -1; ) {
                        received += length;
                        if (received > size) throw new IllegalStateException();
                        digest.update(bytes, 0, length);
                        output.write(bytes, 0, length);
                    }
                }
                StringBuilder hex = new StringBuilder(64);
                for (byte value : digest.digest()) hex.append(Character.forDigit((value & 255) >>> 4, 16)).append(Character.forDigit(value & 15, 16));
                if (received != size || !hash.contentEquals(hex)) throw new IllegalStateException();
                Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", artifact);
                activity.runOnUiThread(() -> {
                    if (activity.isFinishing() || !activity.unlocked()) { call.reject("Öffne und entsperre STAGE INVENTORY erneut."); return; }
                    try {
                        activity.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                        call.resolve();
                    } catch (RuntimeException issue) { call.reject("Android konnte die Update-Installation nicht öffnen."); }
                });
            } catch (Exception issue) {
                if (artifact != null) artifact.delete();
                call.reject("Das Update konnte nicht sicher heruntergeladen werden.");
            } finally { if (http != null) http.disconnect(); }
        }, "stage-update").start();
    }
}
