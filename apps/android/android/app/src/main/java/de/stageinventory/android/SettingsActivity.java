package de.stageinventory.android;

import android.app.KeyguardManager;
import android.content.Intent;
import android.os.Bundle;
import android.text.InputType;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;

public class SettingsActivity extends AppCompatActivity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        setTitle("STAGE INVENTORY");
        SecureSettings settings = new SecureSettings(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        int spacing = (int) (24 * getResources().getDisplayMetrics().density);
        form.setPadding(spacing, spacing, spacing, spacing);
        TextView heading = new TextView(this);
        heading.setText("Serververbindung");
        heading.setTextSize(24);
        form.addView(heading);
        EditText address = new EditText(this);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setSingleLine(true);
        address.setHint("https://inventar.example.org");
        address.setText(settings.server());
        form.addView(address);
        CheckBox lock = new CheckBox(this);
        lock.setText("App mit Gerätesperre schützen");
        lock.setChecked(settings.locked());
        form.addView(lock);
        Button save = new Button(this);
        save.setText("Speichern und öffnen");
        form.addView(save);
        save.setOnClickListener(view -> {
            KeyguardManager keyguard = getSystemService(KeyguardManager.class);
            if (lock.isChecked() && (keyguard == null || !keyguard.isDeviceSecure())) {
                lock.setError("Richte zuerst eine Geräte-PIN, ein Muster oder ein Gerätepasswort ein.");
                return;
            }
            try {
                settings.save(address.getText().toString(), lock.isChecked());
                startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK));
                finish();
            } catch (IllegalArgumentException issue) {
                address.setError(issue.getMessage());
            } catch (Exception issue) {
                address.setError("Die Geräteeinstellungen konnten nicht sicher gespeichert werden.");
            }
        });
        setContentView(form);
    }
}
