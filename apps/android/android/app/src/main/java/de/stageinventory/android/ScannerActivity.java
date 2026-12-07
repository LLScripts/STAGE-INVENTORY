package de.stageinventory.android;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Bundle;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ExperimentalGetImage;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import com.google.mlkit.vision.barcode.BarcodeScanner;
import com.google.mlkit.vision.barcode.BarcodeScannerOptions;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.common.InputImage;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class ScannerActivity extends AppCompatActivity {
    private final ExecutorService analyzer = Executors.newSingleThreadExecutor();
    private BarcodeScanner scanner;
    private ResultReceiver receiver;
    private PreviewView preview;
    private TextView status;
    private Button torchButton;
    private ToneGenerator tone;
    private boolean torch;
    private boolean completed;
    private String previous = "";
    private long previousAt;
    private final androidx.activity.result.ActivityResultLauncher<String> permission =
        registerForActivityResult(new ActivityResultContracts.RequestPermission(), allowed -> {
            if (allowed) startCamera();
            else fail("Kamerazugriff fehlt. Verwende die manuelle Eingabe oder einen Tastaturscanner.");
        });

    @Override
    @SuppressWarnings("deprecation")
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        receiver = getIntent().getParcelableExtra("receiver");
        if (receiver == null) { finish(); return; }
        FrameLayout root = new FrameLayout(this);
        preview = new PreviewView(this);
        root.addView(preview, new FrameLayout.LayoutParams(-1, -1));
        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setBackgroundColor(0xe6111216);
        controls.setPadding(24, 16, 24, 24);
        status = new TextView(this);
        status.setTextColor(0xffffffff);
        status.setText("Richte die Kamera auf einen Barcode oder QR-Code.");
        controls.addView(status);
        torchButton = new Button(this);
        torchButton.setText("Licht einschalten");
        torchButton.setEnabled(false);
        controls.addView(torchButton);
        Button close = new Button(this);
        close.setText("Kamera schließen");
        close.setOnClickListener(view -> finish());
        controls.addView(close);
        root.addView(controls, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        setContentView(root);
        if (getIntent().getBooleanExtra("sound", false)) {
            try { tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 45); } catch (RuntimeException ignored) {}
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) startCamera();
        else permission.launch(Manifest.permission.CAMERA);
    }

    private void startCamera() {
        scanner = BarcodeScanning.getClient(new BarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_CODE_128, Barcode.FORMAT_QR_CODE, Barcode.FORMAT_EAN_13,
                Barcode.FORMAT_EAN_8, Barcode.FORMAT_UPC_A, Barcode.FORMAT_UPC_E, Barcode.FORMAT_DATA_MATRIX).build());
        var provider = ProcessCameraProvider.getInstance(this);
        provider.addListener(() -> {
            if (isFinishing() || isDestroyed()) return;
            try {
                Preview stream = new Preview.Builder().build();
                stream.setSurfaceProvider(preview.getSurfaceProvider());
                ImageAnalysis analysis = new ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build();
                analysis.setAnalyzer(analyzer, this::read);
                var camera = provider.get().bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, stream, analysis);
                torchButton.setEnabled(camera.getCameraInfo().hasFlashUnit());
                torchButton.setOnClickListener(view -> {
                    torch = !torch;
                    camera.getCameraControl().enableTorch(torch);
                    torchButton.setText(torch ? "Licht ausschalten" : "Licht einschalten");
                });
            } catch (Exception issue) {
                fail("Die Kamera konnte nicht geöffnet werden.");
            }
        }, ContextCompat.getMainExecutor(this));
    }

    @ExperimentalGetImage
    private void read(ImageProxy proxy) {
        var image = proxy.getImage();
        if (image == null) { proxy.close(); return; }
        try {
            scanner.process(InputImage.fromMediaImage(image, proxy.getImageInfo().getRotationDegrees()))
                .addOnSuccessListener(items -> {
                    for (Barcode barcode : items) {
                        String value = barcode.getRawValue();
                        if (value != null && !value.trim().isEmpty() && value.length() <= 200) { deliver(value); break; }
                    }
                })
                .addOnCompleteListener(task -> proxy.close());
        } catch (RuntimeException issue) { proxy.close(); }
    }

    private void deliver(String value) {
        if (completed || isFinishing() || isDestroyed()) return;
        long now = SystemClock.elapsedRealtime();
        if (value.equals(previous) && now - previousAt < 1200) return;
        previous = value;
        previousAt = now;
        status.setText(value);
        if (tone != null) tone.startTone(ToneGenerator.TONE_PROP_BEEP, 80);
        if (getIntent().getBooleanExtra("vibration", false)) status.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
        Bundle data = new Bundle();
        data.putString("value", value);
        receiver.send(1, data);
        if (!getIntent().getBooleanExtra("continuous", false)) {
            completed = true;
            finish();
        }
    }

    private void fail(String error) {
        setResult(RESULT_CANCELED, new Intent().putExtra("error", error));
        finish();
    }

    @Override
    protected void onDestroy() {
        if (scanner != null) scanner.close();
        if (tone != null) tone.release();
        analyzer.shutdown();
        super.onDestroy();
    }
}
