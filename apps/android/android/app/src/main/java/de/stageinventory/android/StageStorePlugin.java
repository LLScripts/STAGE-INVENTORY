package de.stageinventory.android;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "StageStore")
public class StageStorePlugin extends Plugin {
    private static final String RANGE = "server=? AND name>=? AND name<?";
    private String origin;
    private Store store;

    @Override
    public void load() {
        origin = ((MainActivity) getActivity()).origin();
        store = new Store(getContext().getApplicationContext());
    }

    private String check(String key) {
        if (key == null || key.isEmpty() || key.length() > 4096 || key.indexOf(0) >= 0) throw new IllegalArgumentException();
        return key;
    }

    private String[] range(String prefix) { return new String[] { origin, check(prefix), prefix + "\uffff" }; }

    private String read(SQLiteDatabase db, String key) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        String query = "SELECT substr(payload,?,262144) FROM records WHERE server=? AND name=?";
        for (int offset = 1; ; offset += 262144) {
            try (Cursor cursor = db.rawQuery(query, new String[] { Integer.toString(offset), origin, key })) {
                if (!cursor.moveToFirst()) return null;
                byte[] chunk = cursor.getBlob(0);
                if (chunk != null) bytes.write(chunk);
                if (chunk == null || chunk.length < 262144) break;
            }
        }
        return new String(SecureSettings.open(bytes.toByteArray(), origin + "/" + key), StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void get(PluginCall call) {
        try {
            String value = read(store.getReadableDatabase(), check(call.getString("key")));
            call.resolve(new JSObject().put("value", value == null ? JSONObject.NULL : value));
        } catch (Exception issue) { call.reject("Lokale Daten konnten nicht gelesen werden."); }
    }

    @PluginMethod
    public void list(PluginCall call) {
        try {
            SQLiteDatabase db = store.getReadableDatabase();
            JSArray values = new JSArray();
            try (Cursor records = db.query("records", new String[] { "name" }, RANGE,
                range(call.getString("prefix")), null, null, "name")) {
                while (records.moveToNext()) {
                    String value = read(db, records.getString(0));
                    if (value != null) values.put(value);
                }
            }
            call.resolve(new JSObject().put("values", values));
        } catch (Exception issue) { call.reject("Lokale Daten konnten nicht gelesen werden."); }
    }

    @PluginMethod
    public void update(PluginCall call) {
        try {
            SQLiteDatabase db = store.getWritableDatabase();
            db.beginTransaction();
            try {
                JSArray prefixes = call.getArray("prefixes", new JSArray());
                for (int i = 0; i < prefixes.length(); i++) db.delete("records", RANGE, range(prefixes.getString(i)));
                JSArray keys = call.getArray("deletions", new JSArray());
                for (int i = 0; i < keys.length(); i++) {
                    db.delete("records", "server=? AND name=?", new String[] { origin, check(keys.getString(i)) });
                }
                JSArray entries = call.getArray("sets", new JSArray());
                for (int i = 0; i < entries.length(); i++) {
                    JSONArray entry = entries.getJSONArray(i);
                    String name = check(entry.getString(0));
                    ContentValues values = new ContentValues();
                    values.put("server", origin);
                    values.put("name", name);
                    values.put("payload", SecureSettings.seal(entry.getString(1).getBytes(StandardCharsets.UTF_8), origin + "/" + name));
                    if (db.insertWithOnConflict("records", null, values, SQLiteDatabase.CONFLICT_REPLACE) < 0) throw new IllegalStateException();
                }
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
            call.resolve();
        } catch (Exception issue) { call.reject("Lokale Änderungen konnten nicht gespeichert werden."); }
    }

    @Override
    protected void handleOnDestroy() { if (store != null) store.close(); }

    private static class Store extends SQLiteOpenHelper {
        Store(Context context) { super(context, "stage-inventory.db", null, 1); }

        @Override
        public void onCreate(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE records (server TEXT NOT NULL, name TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(server,name))");
        }

        @Override
        public void onUpgrade(SQLiteDatabase db, int before, int after) {
            throw new IllegalStateException("SQLite-Migration fehlt.");
        }
    }
}
