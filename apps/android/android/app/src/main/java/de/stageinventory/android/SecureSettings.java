package de.stageinventory.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.Locale;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class SecureSettings {
    private static final String KEY = "stage-inventory-local-v1";
    private final SharedPreferences preferences;

    SecureSettings(Context context) {
        preferences = context.getSharedPreferences("stage_settings", Context.MODE_PRIVATE);
    }

    static String origin(String value) {
        try {
            URI uri = URI.create(value.trim());
            String host = uri.getHost();
            int port = uri.getPort();
            if (!"https".equalsIgnoreCase(uri.getScheme()) || host == null || uri.getRawUserInfo() != null
                || uri.getRawQuery() != null || uri.getRawFragment() != null
                || !uri.getRawPath().matches("/?") || port == 0 || port > 65535) {
                throw new IllegalArgumentException();
            }
            return "https://" + host.toLowerCase(Locale.ROOT) + (port == -1 || port == 443 ? "" : ":" + port);
        } catch (IllegalArgumentException issue) {
            throw new IllegalArgumentException("Gib eine HTTPS-Serveradresse ohne Pfad oder Anmeldedaten ein.");
        }
    }

    private static synchronized SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY)) return (SecretKey) store.getKey(KEY, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    static byte[] seal(byte[] data, String context) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD(context.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        byte[] ciphertext = cipher.doFinal(data);
        byte[] packed = Arrays.copyOf(iv, iv.length + ciphertext.length);
        System.arraycopy(ciphertext, 0, packed, iv.length, ciphertext.length);
        return packed;
    }

    static byte[] open(byte[] data, String context) throws Exception {
        if (data.length < 28) throw new IllegalArgumentException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Arrays.copyOf(data, 12)));
        cipher.updateAAD(context.getBytes(StandardCharsets.UTF_8));
        return cipher.doFinal(data, 12, data.length - 12);
    }

    String server() {
        String encoded = preferences.getString("origin", null);
        if (encoded == null) return null;
        try {
            return origin(new String(open(Base64.decode(encoded, Base64.NO_WRAP), "origin"), StandardCharsets.UTF_8));
        } catch (Exception issue) {
            return null;
        }
    }

    boolean locked() { return preferences.getBoolean("lock", false); }

    void save(String value, boolean lock) throws Exception {
        String encoded = Base64.encodeToString(seal(origin(value).getBytes(StandardCharsets.UTF_8), "origin"), Base64.NO_WRAP);
        if (!preferences.edit().putString("origin", encoded).putBoolean("lock", lock).commit()) {
            throw new IllegalStateException("Die Geräteeinstellungen konnten nicht gespeichert werden.");
        }
    }
}
