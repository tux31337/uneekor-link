package com.uneekor.link.sharedtrial;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.view.View;
import android.view.WindowInsets;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class Trial extends Activity {
    private WebView page;
    private String origin;
    private PermissionRequest camera;
    private static final String KEY = "shared-014";

    private String asset(String name) throws IOException {
        try (InputStream in = getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY)) return (SecretKey)store.getKey(KEY, null);
        KeyGenerator gen = KeyGenerator.getInstance("AES", "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
        return gen.generateKey();
    }

    // Only the bundled page runs. Each installation holds one test identity and its controller.
    public final class Local {
        @JavascriptInterface public String network() {
            ConnectivityManager manager = getSystemService(ConnectivityManager.class);
            NetworkCapabilities caps = manager.getNetworkCapabilities(manager.getActiveNetwork());
            if (caps == null) return "오프라인";
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return "VPN";
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return "모바일 데이터";
            return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "Wi-Fi" : "기타 네트워크";
        }

        @JavascriptInterface public boolean save(String value) {
            try {
                if (value.length() > 2048) return false;
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, key());
                c.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
                byte[] sealed = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
                return getPreferences(MODE_PRIVATE).edit()
                    .putString("data", Base64.encodeToString(sealed, Base64.NO_WRAP))
                    .putString("iv", Base64.encodeToString(c.getIV(), Base64.NO_WRAP)).commit();
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface public String read() {
            try {
                String data = getPreferences(MODE_PRIVATE).getString("data", null);
                if (data == null) return "{}";
                String iv = getPreferences(MODE_PRIVATE).getString("iv", null);
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
                c.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
                return new String(c.doFinal(Base64.decode(data, Base64.NO_WRAP)), StandardCharsets.UTF_8);
            } catch (Exception e) { return ""; }
        }
    }

    private void cameraResult(boolean grant) {
        if (camera == null) return;
        if (grant) camera.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        else camera.deny();
        camera = null;
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == 8) cameraResult(results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED);
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        try {
            origin = asset("origin.txt").trim();
            page = new WebView(this);
            setContentView(page);
            page.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override public WindowInsets onApplyWindowInsets(View v, WindowInsets i) {
                    v.setPadding(i.getSystemWindowInsetLeft(), i.getSystemWindowInsetTop(),
                        i.getSystemWindowInsetRight(), i.getSystemWindowInsetBottom());
                    return i;
                }
            });
            WebSettings options = page.getSettings();
            options.setJavaScriptEnabled(true);
            options.setAllowFileAccess(false);
            options.setAllowContentAccess(false);
            options.setMediaPlaybackRequiresUserGesture(false);
            options.setCacheMode(WebSettings.LOAD_NO_CACHE);
            options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            CookieManager.getInstance().setAcceptCookie(false);
            String home = origin + "/shared/trial/";
            byte[] html = asset("index.html").getBytes(StandardCharsets.UTF_8);
            page.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }
                @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                    Uri url = r.getUrl();
                    // Always supply the main document from this APK. Only the API goes over the wire.
                    if (r.isForMainFrame() && url.toString().equals(home))
                        return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(html));
                    if (!r.isForMainFrame() && url.toString().startsWith(origin + "/shared/v1/")) return null;
                    return new WebResourceResponse("text/plain", "utf-8", null);
                }
            });
            page.setWebChromeClient(new WebChromeClient() {
                @Override public void onPermissionRequest(PermissionRequest req) {
                    String[] resources = req.getResources();
                    if (camera != null || !req.getOrigin().toString().replaceFirst("/$", "").equals(origin) ||
                        resources.length != 1 || !PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resources[0])) {
                        req.deny(); return;
                    }
                    camera = req;
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) cameraResult(true);
                    else requestPermissions(new String[]{Manifest.permission.CAMERA}, 8);
                }
                @Override public void onPermissionRequestCanceled(PermissionRequest req) {
                    if (camera == req) camera = null;
                }
            });
            page.addJavascriptInterface(new Local(), "TrialStore");
            page.loadUrl(home);
        } catch (IOException e) { finish(); }
    }

    @Override protected void onStop() {
        super.onStop();
        if (page != null) page.evaluateJavascript("window.stopTrial?.()", null);
    }

    @Override protected void onDestroy() {
        cameraResult(false);
        if (page != null) { page.removeJavascriptInterface("TrialStore"); page.destroy(); }
        super.onDestroy();
    }
}
