package cn.local.pocketchat;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.database.Cursor;
import android.provider.OpenableColumns;
import android.graphics.Color;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.provider.MediaStore;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.File;
import java.util.UUID;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Set;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class MainActivity extends Activity {

    private static final String APP_HOST = "app.local";
    private static final String APP_START_URL = "https://app.local/index.html";
    private static final String PREFS_NAME = "pocketchat_state";
    private static final String PREF_KEY_STATE = "encrypted_state";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "pocketchat_state_key";
    private static final int CONNECT_TIMEOUT_MS = 20_000;
    private static final int READ_TIMEOUT_MS = 90_000;
    private static final int SEARCH_READ_TIMEOUT_MS = 180_000;
    private static final long MAX_NON_STREAM_BYTES = 8L * 1024 * 1024;
    private static final int STREAM_FLUSH_INTERVAL_MS = 40;
    private static final int STREAM_FLUSH_CHARS = 8192;
    private static final int STREAM_READ_CHARS = 4096;
    private static final int MAX_SSE_LINE_CHARS = 256 * 1024;
    private static final int MAX_SSE_DATA_CHARS = 256 * 1024;
    private static final long MAX_REQUEST_READ_TIMEOUT_MS = 300_000L;
    private static final long MAX_RESPONSE_BYTES = 24L * 1024 * 1024;
    private static final int THEME_LIGHT_BG = 0xFFF7F8FA;
    private static final int THEME_DARK_BG = 0xFF131615;
    private static final String STORAGE_ERROR_JSON = "{\"storageError\":true}";

    private static final Map<String, String> MIME_TYPES = new HashMap<>();
    private static final Map<String, String> TEXT_ENCODINGS = new HashMap<>();

    static {
        MIME_TYPES.put("html", "text/html");
        MIME_TYPES.put("htm", "text/html");
        MIME_TYPES.put("js", "application/javascript");
        MIME_TYPES.put("mjs", "application/javascript");
        MIME_TYPES.put("css", "text/css");
        MIME_TYPES.put("json", "application/json");
        MIME_TYPES.put("map", "application/json");
        MIME_TYPES.put("svg", "image/svg+xml");
        MIME_TYPES.put("png", "image/png");
        MIME_TYPES.put("jpg", "image/jpeg");
        MIME_TYPES.put("jpeg", "image/jpeg");
        MIME_TYPES.put("gif", "image/gif");
        MIME_TYPES.put("webp", "image/webp");
        MIME_TYPES.put("ico", "image/x-icon");
        MIME_TYPES.put("woff", "font/woff");
        MIME_TYPES.put("woff2", "font/woff2");
        MIME_TYPES.put("ttf", "font/ttf");
        MIME_TYPES.put("otf", "font/otf");
        MIME_TYPES.put("txt", "text/plain");
        MIME_TYPES.put("xml", "application/xml");

        for (String mime : new String[]{"text/html", "application/javascript", "text/css",
                "application/json", "image/svg+xml", "text/plain", "application/xml"}) {
            TEXT_ENCODINGS.put(mime, "UTF-8");
        }
    }

    private FrameLayout root;
    private WebView webView;
    private String currentTheme = null;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService ioExecutor = Executors.newFixedThreadPool(4);
    private final ExecutorService stateExecutor = Executors.newSingleThreadExecutor();
    private final ConcurrentHashMap<String, NetworkTask> activeTasks = new ConcurrentHashMap<>();
    private volatile boolean destroyed = false;
    // Accessed only on the main thread; one lease per assistant reply, including compatibility retries.
    private final Set<String> replyLeases = new HashSet<>();
    private static final int NOTIFICATION_REQUEST = 4104;
    private static final int PICK_ATTACHMENTS = 4101;
    private static final int MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;
    private static final int MAX_TEXT_ATTACHMENT_BYTES = 128 * 1024;
    private static final int MAX_ATTACHMENTS = 4;
    private static final int TAKE_PHOTO = 4102;
    private String attachmentRequestId;
    private String attachmentMode;
    private File cameraFile;
    private Uri cameraUri;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        HttpURLConnection.setFollowRedirects(false);

        root = new FrameLayout(this);
        webView = new WebView(this);
        configureWebView();
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        installInsets();
        applyTheme();

        webView.loadUrl(APP_START_URL);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyTheme();
    }

    private boolean isDarkAppearance() {
        if ("dark".equalsIgnoreCase(currentTheme)) return true;
        if ("light".equalsIgnoreCase(currentTheme)) return false;
        int night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return night == Configuration.UI_MODE_NIGHT_YES;
    }

    private void applyTheme() {
        boolean dark = isDarkAppearance();
        int bg = dark ? THEME_DARK_BG : THEME_LIGHT_BG;
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        root.setBackgroundColor(bg);
        webView.setBackgroundColor(bg);
        applySystemBarsAppearance(!dark);
    }

    private void applySystemBarsAppearance(boolean lightIcons) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(lightIcons ? mask : 0, mask);
            }
        } else if (Build.VERSION.SDK_INT >= 26) {
            View decor = getWindow().getDecorView();
            int mask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 27) {
                mask |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            int flags = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility((flags & ~mask) | (lightIcons ? mask : 0));
        }
    }

    private void installInsets() {
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                int bottom = Math.max(bars.bottom, insets.getInsets(WindowInsets.Type.ime()).bottom);
                v.setPadding(bars.left, bars.top, bars.right, bottom);
                return WindowInsets.CONSUMED;
            });
        } else {
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
                return insets;
            });
        }
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        webView.addJavascriptInterface(new NativeBridge(), "Android");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (!"GET".equalsIgnoreCase(request.getMethod())) {
                    return errorResponse(405, "Method Not Allowed");
                }
                return serveAssetOrBlock(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isAppAssetUrl(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri uri = null;
                try {
                    uri = Uri.parse(url);
                } catch (Exception ignored) {
                }
                return uri == null || !isAppAssetUrl(uri);
            }
        });
    }

    private boolean isAppAssetUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        String host = uri.getHost();
        int port = uri.getPort();
        return "https".equalsIgnoreCase(scheme)
                && APP_HOST.equalsIgnoreCase(host)
                && (port == -1 || port == 443)
                && uri.getEncodedQuery() == null
                && uri.getEncodedFragment() == null
                && uri.getUserInfo() == null
                && (uri.getEncodedAuthority() == null || !uri.getEncodedAuthority().contains("@"));
    }

    private WebResourceResponse serveAssetOrBlock(Uri uri) {
        if (!isAppAssetUrl(uri)) return errorResponse(403, "Forbidden");

        String encodedPath = uri.getEncodedPath();
        if (encodedPath == null) encodedPath = "/";
        String decoded;
        try {
            decoded = Uri.decode(encodedPath);
        } catch (Exception e) {
            return errorResponse(400, "Bad Request");
        }
        if (!decoded.startsWith("/") || decoded.indexOf('\0') >= 0
                || decoded.indexOf('\\') >= 0 || decoded.contains("..")) {
            return errorResponse(403, "Forbidden");
        }
        String assetPath = decoded.substring(1);
        if (assetPath.isEmpty()) assetPath = "index.html";

        String mime = mimeFor(assetPath);
        if (mime == null) return errorResponse(404, "Not Found");
        try {
            InputStream in = getAssets().open(assetPath);
            return new WebResourceResponse(mime, TEXT_ENCODINGS.get(mime), 200, "OK",
                    Collections.singletonMap("Cache-Control", "no-cache"), in);
        } catch (IOException e) {
            return errorResponse(404, "Not Found");
        }
    }

    private static String mimeFor(String path) {
        int dot = path.lastIndexOf('.');
        if (dot < 0 || dot == path.length() - 1) return null;
        String ext = path.substring(dot + 1).toLowerCase(Locale.US);
        return MIME_TYPES.get(ext);
    }

    private static WebResourceResponse errorResponse(int status, String reason) {
        return new WebResourceResponse("text/plain", "UTF-8", status, reason,
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    @Override
    public void onBackPressed() {
        if (destroyed) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript("window.onNativeBack && window.onNativeBack()", value -> {
            if (destroyed || "true".equals(value)) return;
            if (!replyLeases.isEmpty()) {
                moveTaskToBack(true);
                return;
            }
            new AlertDialog.Builder(this)
                    .setTitle(R.string.exit_confirm_title)
                    .setMessage(R.string.exit_confirm_message)
                    .setNegativeButton(R.string.exit_confirm_cancel, null)
                    .setPositiveButton(R.string.exit_confirm_ok, (dialog, which) -> finish())
                    .show();
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        // Non-blocking nudge: let the frontend snapshot any pending state before the activity can be destroyed.
        if (!destroyed && webView != null) {
            webView.evaluateJavascript("window.onNativePersist && window.onNativePersist()", null);
        }
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        if (!replyLeases.isEmpty()) {
            replyLeases.clear();
            ReplyService.stop();
        }
        clearPendingCamera();
        for (NetworkTask task : activeTasks.values()) {
            task.cancel(false);
        }
        activeTasks.clear();
        ioExecutor.shutdown();
        root.setOnApplyWindowInsetsListener(null);
        webView.removeJavascriptInterface("Android");
        webView.stopLoading();
        webView.destroy();
        // Shut down only after the WebView is gone so queued/in-flight saveState callbacks can still commit.
        stateExecutor.shutdown();
        super.onDestroy();
    }

    private void emit(JSONObject event) {
        if (destroyed) return;
        final String js = "window.NativeEvents && window.NativeEvents(" + event.toString() + ")";
        mainHandler.post(() -> {
            if (destroyed) return;
            webView.evaluateJavascript(js, null);
        });
    }

    private void emitError(String id, String message) {
        try {
            emit(new JSONObject()
                    .put("id", id == null ? "" : id)
                    .put("type", "error")
                    .put("message", message == null ? "unknown error" : message));
        } catch (Exception ignored) {
        }
    }

    private void emitStorageError(String message) {
        try {
            emit(new JSONObject()
                    .put("id", "storage")
                    .put("type", "storage-error")
                    .put("message", message == null ? "unknown storage error" : message));
        } catch (Exception ignored) {
        }
    }

    private void emitStorageSaved() {
        try {
            emit(new JSONObject().put("id", "storage").put("type", "storage-saved"));
        } catch (Exception ignored) {
        }
    }

    private static String describe(Exception e) {
        String msg = e.getMessage();
        return msg == null || msg.isEmpty() ? e.getClass().getSimpleName() : msg;
    }

    private static String optStringOrNull(JSONObject obj, String key) {
        if (obj == null || obj.isNull(key)) return null;
        String value = obj.optString(key, null);
        if (value == null || value.isEmpty()) return null;
        return value;
    }

    private static boolean hasControlChars(String value) {
        if (value == null) return false;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7f) return true;
        }
        return false;
    }

    private static String readFully(InputStream in, long maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        long total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (total > maxBytes) throw new IOException("response exceeds size limit");
            out.write(buf, 0, n);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private synchronized SecretKey getOrCreateKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        Key key = ks.getKey(KEY_ALIAS, null);
        if (key instanceof SecretKey) return (SecretKey) key;
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build();
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        kg.init(spec);
        return kg.generateKey();
    }

    private void persistState(String json) {
        try {
            String encoded = encrypt(json);
            boolean committed = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit().putString(PREF_KEY_STATE, encoded).commit();
            if (committed) {
                emitStorageSaved();
            } else {
                emitStorageError("failed to commit state");
            }
        } catch (Exception e) {
            emitStorageError(describe(e));
        }
    }

    private String encrypt(String plaintext) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
        byte[] iv = cipher.getIV();
        if (iv == null || iv.length != 12) throw new IOException("invalid cipher IV");
        byte[] encrypted = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        byte[] payload = new byte[iv.length + encrypted.length];
        System.arraycopy(iv, 0, payload, 0, iv.length);
        System.arraycopy(encrypted, 0, payload, iv.length, encrypted.length);
        return Base64.encodeToString(payload, Base64.NO_WRAP);
    }

    private String decrypt(String encoded) throws Exception {
        byte[] payload = Base64.decode(encoded, Base64.NO_WRAP);
        if (payload.length <= 12) throw new IOException("invalid encrypted state");
        byte[] iv = Arrays.copyOfRange(payload, 0, 12);
        byte[] ciphertext = Arrays.copyOfRange(payload, 12, payload.length);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(128, iv));
        return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
    }

    private void emitAttachments(String id, JSONArray files, String warning) {
        try {
            // Send binary payload across the WebView bridge in bounded pieces.
            for (int i = 0; i < files.length(); i++) {
                JSONObject entry = files.getJSONObject(i);
                String key = entry.has("data") ? "data" : "text";
                String payload = entry.getString(key);
                entry.remove(key);
                emit(new JSONObject().put("id", id).put("type", "attachment-entry")
                        .put("index", i).put("field", key).put("entry", entry));
                for (int off = 0; off < payload.length();) {
                    int end = Math.min(off + 32_768, payload.length());
                    if (end < payload.length() && Character.isHighSurrogate(payload.charAt(end - 1))) end--;
                    emit(new JSONObject().put("id", id).put("type", "attachment-part")
                            .put("index", i).put("part", payload.substring(off, end)));
                    off = end;
                }
            }
            emit(new JSONObject().put("id", id).put("type", "attachment-selection").put("warning", warning));
        } catch (Exception ignored) { }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if ((requestCode != PICK_ATTACHMENTS && requestCode != TAKE_PHOTO) || attachmentRequestId == null) return;
        String id = attachmentRequestId;
        String mode = attachmentMode;
        attachmentRequestId = null;
        attachmentMode = null;
        if (requestCode == TAKE_PHOTO) {
            File file = cameraFile;
            Uri uri = cameraUri;
            cameraFile = null;
            cameraUri = null;
            if (uri != null) revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            if (resultCode != RESULT_OK || file == null) {
                if (file != null) file.delete();
                emitAttachments(id, new JSONArray(), "");
                return;
            }
            ioExecutor.execute(() -> {
                try { emitAttachments(id, new JSONArray().put(readCameraPhoto(file)), ""); }
                catch (Exception e) { emitAttachments(id, new JSONArray(), "无法读取拍摄的照片，请重新拍摄"); }
                finally { file.delete(); }
            });
            return;
        }
        if (resultCode != RESULT_OK || data == null) { emitAttachments(id, new JSONArray(), ""); return; }
        ClipData clips = data.getClipData();
        int count = clips == null ? 1 : clips.getItemCount();
        ioExecutor.execute(() -> {
            JSONArray files = new JSONArray();
            boolean refused = count > MAX_ATTACHMENTS;
            int remaining = MAX_ATTACHMENT_BYTES;
            for (int i = 0; i < Math.min(count, MAX_ATTACHMENTS) && !destroyed; i++) {
                Uri uri = clips == null ? data.getData() : clips.getItemAt(i).getUri();
                try {
                    JSONObject file = readAttachment(uri, remaining, mode);
                    remaining -= file.getInt("size");
                    files.put(file);
                } catch (Exception ignored) { refused = true; }
            }
            emitAttachments(id, files, refused ? "部分附件未读取：请检查文件类型、大小或 UTF-8 编码" : "");
        });
    }

    private void clearPendingCamera() {
        if (cameraUri != null) revokeUriPermission(cameraUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        if (cameraFile != null) cameraFile.delete();
        cameraUri = null;
        cameraFile = null;
    }

    private JSONObject readCameraPhoto(File file) throws Exception {
        BitmapFactory.Options dimensions = new BitmapFactory.Options();
        dimensions.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getPath(), dimensions);
        if (dimensions.outWidth < 1 || dimensions.outHeight < 1) throw new IOException("invalid photo");
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = 1;
        while (Math.max(dimensions.outWidth, dimensions.outHeight) / options.inSampleSize > 2400) options.inSampleSize *= 2;
        Bitmap source = BitmapFactory.decodeFile(file.getPath(), options);
        if (source == null) throw new IOException("invalid photo");
        Bitmap oriented = source;
        try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            ExifInterface exif = new ExifInterface(file.getPath());
            Matrix matrix = new Matrix();
            switch (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: matrix.setScale(-1, 1); break;
                case ExifInterface.ORIENTATION_ROTATE_180: matrix.setRotate(180); break;
                case ExifInterface.ORIENTATION_FLIP_VERTICAL: matrix.setScale(1, -1); break;
                case ExifInterface.ORIENTATION_TRANSPOSE: matrix.setRotate(90); matrix.postScale(-1, 1); break;
                case ExifInterface.ORIENTATION_ROTATE_90: matrix.setRotate(90); break;
                case ExifInterface.ORIENTATION_TRANSVERSE: matrix.setRotate(-90); matrix.postScale(-1, 1); break;
                case ExifInterface.ORIENTATION_ROTATE_270: matrix.setRotate(-90); break;
                default: break;
            }
            if (!matrix.isIdentity()) oriented = Bitmap.createBitmap(source, 0, 0, source.getWidth(), source.getHeight(), matrix, true);
            if (!oriented.compress(Bitmap.CompressFormat.JPEG, 85, out) || out.size() == 0 || out.size() > MAX_ATTACHMENT_BYTES) throw new IOException("photo too large");
            byte[] bytes = out.toByteArray();
            return new JSONObject().put("name", "拍照-" + System.currentTimeMillis() + ".jpg")
                    .put("mime", "image/jpeg").put("size", bytes.length)
                    .put("data", "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP));
        } finally {
            if (oriented != source) oriented.recycle();
            source.recycle();
        }
    }

    private JSONObject readAttachment(Uri uri, int remaining, String mode) throws Exception {
        if (uri == null || !"content".equals(uri.getScheme()) || remaining <= 0) throw new IOException("invalid file");
        String name = null;
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameColumn >= 0) name = cursor.getString(nameColumn);
                if (sizeColumn >= 0 && !cursor.isNull(sizeColumn) && cursor.getLong(sizeColumn) > remaining) throw new IOException("file too large");
            }
        }
        if (name == null || name.length() > 255) throw new IOException("invalid filename");
        String declared = getContentResolver().getType(uri);
        if (declared != null && (declared.startsWith("video/") || declared.startsWith("audio/"))) throw new IOException("unsupported media");
        String lower = name.toLowerCase(Locale.ROOT);
        String mime;
        if (lower.endsWith(".pdf")) mime = "application/pdf";
        else if (lower.endsWith(".png")) mime = "image/png";
        else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) mime = "image/jpeg";
        else if (lower.endsWith(".webp")) mime = "image/webp";
        else if (lower.matches(".*\\.(txt|md|json|csv|log|xml|ya?ml|js|ts|py|java|c|cpp|h|html|css)$")) mime = "text/plain";
        else throw new IOException("unsupported file");
        if ("photos".equals(mode) != mime.startsWith("image/")) throw new IOException("wrong attachment category");
        int limit = "text/plain".equals(mime) ? Math.min(remaining, MAX_TEXT_ATTACHMENT_BYTES) : remaining;
        byte[] bytes;
        try (InputStream input = getContentResolver().openInputStream(uri); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            if (input == null) throw new IOException("unreadable file");
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) {
                if (read > limit - out.size()) throw new IOException("file too large");
                out.write(buffer, 0, read);
            }
            if (out.size() == 0) throw new IOException("empty file");
            bytes = out.toByteArray();
        }
        JSONObject file = new JSONObject().put("name", name).put("mime", mime).put("size", bytes.length);
        if ("text/plain".equals(mime)) {
            String text = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
            if (text.indexOf(0) >= 0) throw new IOException("binary file");
            return file.put("text", text);
        }
        return file.put("data", "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP));
    }

    private final class NativeBridge {
        @JavascriptInterface
        public void pickAttachments(String id, String mode) {
            mainHandler.post(() -> {
                if (destroyed || id == null || !id.matches("[a-zA-Z0-9-]{1,64}") || attachmentRequestId != null) return;
                if (!"camera".equals(mode) && !"photos".equals(mode) && !"files".equals(mode)) return;
                attachmentRequestId = id;
                attachmentMode = mode;
                try {
                    if ("camera".equals(mode)) {
                        File dir = CameraOutputProvider.directory(MainActivity.this);
                        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("cache unavailable");
                        cameraFile = new File(dir, "capture-" + UUID.randomUUID() + ".jpg");
                        if (!cameraFile.createNewFile()) throw new IOException("capture unavailable");
                        cameraUri = new Uri.Builder().scheme("content").authority(getPackageName() + ".camera-output").appendPath(cameraFile.getName()).build();
                        Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, cameraUri)
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                        camera.setClipData(ClipData.newRawUri("拍照输出", cameraUri));
                        startActivityForResult(camera, TAKE_PHOTO);
                    } else {
                        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                                .setType("photos".equals(mode) ? "image/*" : "*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                                .putExtra(Intent.EXTRA_MIME_TYPES, "photos".equals(mode)
                                        ? new String[]{"image/jpeg", "image/png", "image/webp"}
                                        : new String[]{"application/pdf", "text/*", "application/json", "application/xml", "application/javascript", "application/x-yaml", "application/octet-stream"});
                        startActivityForResult(picker, PICK_ATTACHMENTS);
                    }
                } catch (Exception e) {
                    attachmentRequestId = null;
                    attachmentMode = null;
                    clearPendingCamera();
                    emitAttachments(id, new JSONArray(), "camera".equals(mode) ? "无法打开系统相机" : "无法打开系统文件选择器");
                }
            });
        }

        @JavascriptInterface
        public void setTheme(String theme) {
            mainHandler.post(() -> {
                if (destroyed) return;
                currentTheme = theme;
                applyTheme();
            });
        }

        @JavascriptInterface
        public String loadState() {
            try {
                SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
                String encoded = prefs.getString(PREF_KEY_STATE, "");
                if (encoded == null || encoded.isEmpty()) return "";
                return decrypt(encoded);
            } catch (Exception e) {
                return STORAGE_ERROR_JSON;
            }
        }

        @JavascriptInterface
        public void saveState(String json) {
            if (json == null) return;
            try {
                stateExecutor.execute(() -> persistState(json));
            } catch (RejectedExecutionException e) {
                // The executor may already be shutting down during onDestroy; never drop the last snapshot.
                persistState(json);
            }
        }

        @JavascriptInterface
        public boolean resetState() {
            synchronized (MainActivity.this) {
                try {
                    KeyStore ks = KeyStore.getInstance(KEYSTORE);
                    ks.load(null);
                    // Delete the old key before any new key can be generated by getOrCreateKey().
                    if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS);
                    boolean committed = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                            .edit().remove(PREF_KEY_STATE).commit();
                    if (!committed) {
                        emitStorageError("failed to clear state");
                        return false;
                    }
                    emit(new JSONObject().put("id", "storage").put("type", "storage-reset"));
                    return true;
                } catch (Exception e) {
                    emitStorageError(describe(e));
                    return false;
                }
            }
        }

        @JavascriptInterface
        public void beginBackgroundReply(String id) {
            if (id == null || id.isEmpty() || id.length() > 128) return;
            mainHandler.post(() -> {
                if (destroyed || replyLeases.size() >= 32 || !replyLeases.add(id)) return;
                try {
                    ReplyService.start(MainActivity.this);
                } catch (RuntimeException ignored) {
                    android.widget.Toast.makeText(MainActivity.this, "系统未能启动后台服务，请保持应用打开", android.widget.Toast.LENGTH_SHORT).show();
                    return;
                }
                if (Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    SharedPreferences prefs = getSharedPreferences("background_reply", MODE_PRIVATE);
                    if (!prefs.getBoolean("notification_requested", false)) {
                        prefs.edit().putBoolean("notification_requested", true).apply();
                        requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_REQUEST);
                    }
                }
            });
        }

        @JavascriptInterface
        public void endBackgroundReply(String id) {
            // Enqueue after the final saveState call so short-lived background replies are saved before teardown.
            if (destroyed) return;
            try {
                stateExecutor.execute(() -> mainHandler.post(() -> {
                    if (replyLeases.remove(id) && replyLeases.isEmpty()) ReplyService.stop();
                }));
            } catch (RejectedExecutionException ignored) { }
        }

        @JavascriptInterface
        public void request(String json) {
            JSONObject req;
            try {
                req = new JSONObject(json);
            } catch (Exception e) {
                emitError("", "invalid request json");
                return;
            }
            String id = req.optString("id", "");
            String url = req.optString("url", "");
            String method = req.optString("method", "GET").toUpperCase(Locale.US);
            boolean stream = req.optBoolean("stream", false);
            String body = req.isNull("body") ? null : req.optString("body", null);
            if (id.isEmpty()) {
                emitError("", "missing id");
                return;
            }
            if (!"GET".equals(method) && !"POST".equals(method)) {
                emitError(id, "method must be GET or POST");
                return;
            }
            final URI uri;
            try {
                uri = new URI(url);
            } catch (Exception e) {
                emitError(id, "invalid url");
                return;
            }
            String scheme = uri.getScheme();
            if (scheme == null || (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))) {
                emitError(id, "only http(s) is allowed");
                return;
            }
            if (uri.getRawUserInfo() != null || uri.getUserInfo() != null) {
                emitError(id, "credentials in url are not allowed");
                return;
            }
            if (uri.getHost() == null) {
                emitError(id, "invalid host");
                return;
            }
            JSONObject headers = req.optJSONObject("headers");
            String auth = optStringOrNull(headers, "Authorization");
            String contentType = optStringOrNull(headers, "Content-Type");
            if (hasControlChars(auth) || hasControlChars(contentType)) {
                emitError(id, "invalid header value");
                return;
            }
            // Search-only option: strictly boolean; a non-boolean value is rejected rather than coerced.
            boolean webSearch = false;
            if (req.has("webSearch") && !req.isNull("webSearch")) {
                Object wsValue = req.opt("webSearch");
                if (!(wsValue instanceof Boolean)) {
                    emitError(id, "webSearch must be boolean");
                    return;
                }
                webSearch = (Boolean) wsValue;
            }
            long readTimeoutMs = webSearch ? SEARCH_READ_TIMEOUT_MS : READ_TIMEOUT_MS;
            if (req.has("readTimeoutMs") && !req.isNull("readTimeoutMs")) {
                long value = req.optLong("readTimeoutMs", -1);
                if (value < 20_000L || value > MAX_REQUEST_READ_TIMEOUT_MS) {
                    emitError(id, "readTimeoutMs must be between 20000 and 300000");
                    return;
                }
                readTimeoutMs = value;
            }
            long maxResponseBytes = MAX_NON_STREAM_BYTES;
            if (req.has("maxResponseBytes") && !req.isNull("maxResponseBytes")) {
                long value = req.optLong("maxResponseBytes", -1);
                if (value < MAX_NON_STREAM_BYTES || value > MAX_RESPONSE_BYTES) {
                    emitError(id, "maxResponseBytes must be between 8MB and 24MB");
                    return;
                }
                maxResponseBytes = value;
            }
            if (activeTasks.size() >= 32) {
                emitError(id, "too many active requests");
                return;
            }
            NetworkTask task = new NetworkTask(id, uri.toString(), method, auth, contentType, body,
                    stream, readTimeoutMs, maxResponseBytes);
            if (activeTasks.putIfAbsent(id, task) != null) {
                emitError(id, "duplicate request id");
                return;
            }
            try {
                ioExecutor.execute(task);
            } catch (RejectedExecutionException e) {
                activeTasks.remove(id, task);
                emitError(id, "executor unavailable");
            }
        }

        @JavascriptInterface
        public void cancel(String id) {
            if (id == null) return;
            NetworkTask task = activeTasks.remove(id);
            if (task != null) task.cancel(true);
        }

        @JavascriptInterface
        public void copy(String text) {
            if (text == null) return;
            mainHandler.post(() -> {
                if (destroyed) return;
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("PocketChat", text));
            });
        }

        @JavascriptInterface
        public void openLink(String url) {
            if (url == null) return;
            final Uri parsed;
            try {
                URI uri = new URI(url);
                String scheme = uri.getScheme();
                if (scheme == null || (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))) {
                    return;
                }
                if (uri.getRawUserInfo() != null || uri.getUserInfo() != null || uri.getHost() == null) {
                    return;
                }
                parsed = Uri.parse(uri.toString());
            } catch (Exception e) {
                return;
            }
            mainHandler.post(() -> {
                if (destroyed) return;
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, parsed).addCategory(Intent.CATEGORY_BROWSABLE);
                    // Select a browser rather than an app registered for this specific domain.
                    intent.setSelector(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_BROWSER));
                    // Android 11+ may hide handlers from resolveActivity while still allowing launch.
                    startActivity(intent);
                } catch (Exception ignored) {
                    android.widget.Toast.makeText(MainActivity.this, "无法打开链接，请检查是否已安装浏览器", android.widget.Toast.LENGTH_SHORT).show();
                }
            });
        }
    }

    private final class NetworkTask implements Runnable {
        private final String id;
        private final String url;
        private final String method;
        private final String auth;
        private final String contentType;
        private final String body;
        private final boolean stream;
        private final long readTimeoutMs;
        private final long maxResponseBytes;
        private volatile boolean cancelled;
        private volatile HttpURLConnection connection;
        private volatile boolean readingStream;

        // Batch SSE raw text into chunks instead of one evaluateJavascript per line.
        private final Object streamLock = new Object();
        private final StringBuilder streamPending = new StringBuilder();
        private final StringBuilder sseLine = new StringBuilder();
        private final StringBuilder sseData = new StringBuilder();
        private boolean flushScheduled = false;
        private boolean doneEvent = false;
        private final Runnable flushRunnable = () -> {
            synchronized (streamLock) {
                flushScheduled = false;
                if (!doneEvent) flushPendingLocked();
            }
        };

        NetworkTask(String id, String url, String method, String auth, String contentType,
                    String body, boolean stream, long readTimeoutMs, long maxResponseBytes) {
            this.id = id;
            this.url = url;
            this.method = method;
            this.auth = auth;
            this.contentType = contentType;
            this.body = body;
            this.stream = stream;
            this.readTimeoutMs = readTimeoutMs;
            this.maxResponseBytes = maxResponseBytes;
        }

        void cancel(boolean emitEvent) {
            cancelled = true;
            HttpURLConnection conn = connection;
            if (conn != null) conn.disconnect();
            synchronized (streamLock) {
                cancelFlushLocked();
            }
            if (emitEvent) emitError(id, "cancelled");
        }

        private boolean isCancelled() {
            return cancelled || destroyed;
        }

        private void emitChunk(String text) {
            if (text == null || text.isEmpty() || isCancelled()) return;
            try {
                emit(new JSONObject().put("id", id).put("type", "chunk").put("text", text));
            } catch (Exception ignored) {
            }
        }

        private void cancelFlushLocked() {
            if (flushScheduled) {
                mainHandler.removeCallbacks(flushRunnable);
                flushScheduled = false;
            }
        }

        private void flushPendingLocked() {
            if (streamPending.length() == 0) return;
            String text = streamPending.toString();
            streamPending.setLength(0);
            emitChunk(text);
        }

        // SSE field-line handling: "data:" lines accumulate until a blank line (event boundary).
        // All other field lines (event/id/retry) and comments are ignored; raw text is still forwarded.
        private void handleSseLine(String line) {
            if (line.isEmpty()) {
                checkSseDataDone();
            } else if (line.startsWith("data:")) {
                String value = line.substring(5);
                if (value.startsWith(" ")) value = value.substring(1);
                if (sseData.length() == 0 && "[DONE]".equals(value.trim())) {
                    sseData.setLength(0);
                    doneEvent = true;
                } else if (sseData.length() < MAX_SSE_DATA_CHARS) {
                    sseData.append(value).append('\n');
                }
            }
        }

        private boolean checkSseDataDone() {
            if (sseData.length() == 0) return false;
            String value = sseData.toString();
            sseData.setLength(0);
            if (value.endsWith("\n")) value = value.substring(0, value.length() - 1);
            if ("[DONE]".equals(value.trim())) {
                doneEvent = true;
                return true;
            }
            return false;
        }

        /** Returns true when the SSE [DONE] event has been seen. */
        private boolean feedStreamText(String text) {
            synchronized (streamLock) {
                streamPending.append(text);
                sseLine.append(text);
                int nl;
                while (!doneEvent && (nl = sseLine.indexOf("\n")) >= 0) {
                    String line = sseLine.substring(0, nl);
                    sseLine.delete(0, nl + 1);
                    if (line.endsWith("\r")) line = line.substring(0, line.length() - 1);
                    handleSseLine(line);
                }
                if (sseLine.length() > MAX_SSE_LINE_CHARS) sseLine.setLength(0);
                if (doneEvent || streamPending.length() >= STREAM_FLUSH_CHARS) {
                    cancelFlushLocked();
                    flushPendingLocked();
                } else if (!flushScheduled && streamPending.length() > 0) {
                    flushScheduled = true;
                    mainHandler.postDelayed(flushRunnable, STREAM_FLUSH_INTERVAL_MS);
                }
                return doneEvent;
            }
        }

        private void finishStream() {
            synchronized (streamLock) {
                cancelFlushLocked();
                if (!doneEvent) {
                    if (sseLine.length() > 0) {
                        String tail = sseLine.toString();
                        sseLine.setLength(0);
                        if (tail.endsWith("\r")) tail = tail.substring(0, tail.length() - 1);
                        handleSseLine(tail);
                    }
                    checkSseDataDone();
                }
                flushPendingLocked();
            }
        }

        @Override
        public void run() {
            if (isCancelled()) return;
            try {
                URL target = new URL(url);
                HttpURLConnection conn = (HttpURLConnection) target.openConnection();
                connection = conn;
                if (isCancelled()) return;
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout((int) readTimeoutMs);
                conn.setRequestMethod(method);
                if (auth != null) conn.setRequestProperty("Authorization", auth);
                if (contentType != null) conn.setRequestProperty("Content-Type", contentType);
                if ("POST".equals(method)) {
                    byte[] payload = body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
                    if (payload.length > 12L * 1024 * 1024) throw new IOException("请求正文超过 12 MB，请减少附件或另开对话");
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(payload.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(payload);
                    }
                }
                int status = conn.getResponseCode();
                if (isCancelled()) return;
                boolean ok = status >= 200 && status < 300;
                InputStream in = ok ? conn.getInputStream() : conn.getErrorStream();
                if (!ok || !stream) {
                    String text = in == null ? "" : readFully(in, maxResponseBytes);
                    if (!isCancelled()) {
                        emit(new JSONObject()
                                .put("id", id)
                                .put("type", "response")
                                .put("status", status)
                                .put("body", text));
                    }
                    return;
                }
                emit(new JSONObject().put("id", id).put("type", "start").put("status", status));
                readingStream = true;
                if (in != null) {
                    try (InputStreamReader reader = new InputStreamReader(in, StandardCharsets.UTF_8)) {
                        char[] buf = new char[STREAM_READ_CHARS];
                        int n;
                        long receivedChars = 0;
                        // Bound a continuously active upstream that never sends [DONE].
                        // The UI retains the entire reply for history, so do not let it grow forever.
                        final long maxStreamChars = 8L * 1024 * 1024;
                        while (!isCancelled() && (n = reader.read(buf)) != -1) {
                            receivedChars += n;
                            if (receivedChars > maxStreamChars) throw new IOException("stream exceeds 8M character limit");
                            if (feedStreamText(new String(buf, 0, n))) break;
                        }
                    }
                }
                if (!isCancelled()) {
                    finishStream();
                    emit(new JSONObject().put("id", id).put("type", "end"));
                }
            } catch (Exception e) {
                synchronized (streamLock) {
                    cancelFlushLocked();
                    streamPending.setLength(0);
                }
                if (!isCancelled()) {
                    if (e instanceof SocketTimeoutException && readingStream) {
                        emitError(id, "读取超时（" + (readTimeoutMs / 1000) + "秒内无新数据）");
                    } else {
                        emitError(id, describe(e));
                    }
                }
            } finally {
                readingStream = false;
                activeTasks.remove(id, this);
                HttpURLConnection conn = connection;
                if (conn != null) conn.disconnect();
            }
        }
    }
}
