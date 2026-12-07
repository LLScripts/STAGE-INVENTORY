package de.stageinventory.android;

import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceError;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.CapConfig;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    private String origin;
    private boolean locked;
    private boolean prompting;
    private FrameLayout cover;
    private AlertDialog connectionError;
    private static final Pattern IDENTIFIER = Pattern.compile("[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}");

    @Override
    protected void onCreate(Bundle state) {
        SecureSettings settings = new SecureSettings(this);
        origin = settings.server();
        locked = settings.locked();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        super.onCreate(state);
        if (origin == null) openSettings();
    }

    @Override
    protected void load() {
        if (origin == null) return;
        config = new CapConfig.Builder(this).setServerUrl(origin).setResolveServiceWorkerRequests(false)
            .setAllowMixedContent(false).setLoggingEnabled(false).setWebContentsDebuggingEnabled(false).create();
        registerPlugin(StageDevicePlugin.class);
        registerPlugin(StageSessionPlugin.class);
        registerPlugin(StageStorePlugin.class);
        super.load();
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
                if (!request.isForMainFrame()) return true;
                return !onOrigin(request.getUrl());
            }

            @Override
            public void onReceivedError(WebView web, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(web, request, error);
                if (!request.isForMainFrame() || isFinishing() || connectionError != null) return;
                var dialog = new AlertDialog.Builder(MainActivity.this).setTitle("Server nicht erreichbar")
                    .setMessage("Prüfe die Internetverbindung und die HTTPS-Adresse.")
                    .setPositiveButton("Erneut versuchen", (view, choice) -> web.reload())
                    .setNegativeButton("Server-Adresse ändern", (view, choice) -> {
                        if (unlocked()) openSettings();
                        else authenticate();
                    }).create();
                dialog.setOnDismissListener(view -> connectionError = null);
                connectionError = dialog;
                dialog.show();
            }
        });
        WebView web = bridge.getWebView();
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setSupportMultipleWindows(false);
        web.getSettings().setJavaScriptCanOpenWindowsAutomatically(false);
        if (locked) conceal();
    }

    boolean onOrigin(Uri url) {
        if (url == null || url.getScheme() == null || url.getEncodedAuthority() == null) return false;
        try {
            return origin.equals(SecureSettings.origin(url.getScheme() + "://" + url.getEncodedAuthority()));
        } catch (IllegalArgumentException issue) {
            return false;
        }
    }

    String origin() { return origin; }
    boolean unlocked() { return !locked || cover == null; }

    void openSettings() {
        if (!unlocked() && origin != null) return;
        startActivity(new Intent(this, SettingsActivity.class));
        finish();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri link = intent == null ? null : intent.getData();
        if (bridge == null || link == null || !link.isHierarchical() || !"stageinventory".equals(link.getScheme())
            || !"asset".equals(link.getHost()) || (link.getPath() != null && !link.getPath().isEmpty())) return;
        String workspace = link.getQueryParameter("workspace");
        String item = link.getQueryParameter("asset");
        if (workspace == null || item == null || !IDENTIFIER.matcher(workspace).matches() || !IDENTIFIER.matcher(item).matches()) return;
        bridge.getWebView().loadUrl(origin + "/?workspace=" + workspace + "&asset=" + item);
    }

    private void conceal() {
        if (cover != null || bridge == null) return;
        FrameLayout root = findViewById(android.R.id.content);
        cover = new FrameLayout(this);
        cover.setBackgroundColor(Color.rgb(17, 18, 22));
        cover.setClickable(true);
        Button button = new Button(this);
        button.setText("STAGE INVENTORY entsperren");
        button.setOnClickListener(view -> authenticate());
        FrameLayout.LayoutParams center = new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER);
        cover.addView(button, center);
        root.addView(cover, new FrameLayout.LayoutParams(-1, -1));
        bridge.getWebView().setVisibility(View.INVISIBLE);
    }

    private void authenticate() {
        if (prompting || cover == null) return;
        prompting = true;
        BiometricPrompt prompt = new BiometricPrompt(this, ContextCompat.getMainExecutor(this),
            new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    prompting = false;
                    FrameLayout root = findViewById(android.R.id.content);
                    root.removeView(cover);
                    cover = null;
                    bridge.getWebView().setVisibility(View.VISIBLE);
                }

                @Override
                public void onAuthenticationError(int code, CharSequence message) { prompting = false; }
            });
        prompt.authenticate(new BiometricPrompt.PromptInfo.Builder()
            .setTitle("STAGE INVENTORY entsperren")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK
                | BiometricManager.Authenticators.DEVICE_CREDENTIAL).build());
    }

    @Override
    public void onStop() {
        if (locked) conceal();
        super.onStop();
    }
}
