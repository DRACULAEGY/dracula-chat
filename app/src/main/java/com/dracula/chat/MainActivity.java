package com.dracula.chat;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.net.Uri;
import android.provider.Settings;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.provider.MediaStore;
import android.content.ContentUris;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.util.Base64;
import android.util.Size;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import android.util.Log;
import com.google.firebase.messaging.FirebaseMessaging;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends android.app.Activity {

    public static final String APP_URL = "https://dracula-chat.web.app/";
    private WebView web;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int REQ_FILE = 77;
    private PermissionRequest pendingRequest;
    private static final int REQ_MEDIA = 41;
    private static final int REQ_NOTIFY = 43;
    private static final int REQ_LOCATION = 44;

    // ---- app lock state ----
    private FrameLayout root;
    private View lockView;
    private boolean unlocked = false;        // true while this foreground session is unlocked
    private boolean callActive = false;      // a call UI is on screen in the web app
    private boolean hiddenForCall = false;   // lock was up, hidden only because of a call
    private long pausedAt = 0;
    // Auto-lock delay: chosen by the user in the web app's settings. -1 means never.
    private static final String P_LOCK_MS = "lock_ms";
    private long lockDelayMs() {
        long v = getSharedPreferences(PREFS, MODE_PRIVATE).getLong(P_LOCK_MS, 15000L);
        return v;
    }
    private static final String PREFS = "dchat_lock";
    private static final String P_SALT = "salt";
    private static final String P_HASH = "hash";

    /** The call channel must exist before any push arrives, or Android shows the call on its fallback channel. */
    private void ensureCallChannel() {
        if (android.os.Build.VERSION.SDK_INT < 26) return;
        android.app.NotificationManager nm = (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        android.app.NotificationChannel ch = new android.app.NotificationChannel(
                "dichat_calls", "المكالمات", android.app.NotificationManager.IMPORTANCE_HIGH);
        ch.setBypassDnd(true);
        ch.enableVibration(true);
        ch.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);
        android.app.NotificationChannel msg = new android.app.NotificationChannel(
                "dichat_messages", "الرسائل", android.app.NotificationManager.IMPORTANCE_HIGH);
        nm.createNotificationChannel(msg);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ensureCallChannel();

        root = new FrameLayout(this);
        web = new WebView(this);
        web.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(web);
        setContentView(root);

        askNotifications();
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (!task.isSuccessful()) { Log.i("DChatPush", "fcm token failed: " + task.getException()); return; }
            final String tok = task.getResult();
            fcmToken = tok;
            Log.i("DChatPush", "fcm token: " + tok);
            // Hand it over repeatedly: the page may still be loading when the token arrives.
            for (long delay : new long[]{2000, 6000, 12000, 20000}) {
                web.postDelayed(() -> {
                    if (web != null) web.evaluateJavascript("window.__setPushToken && window.__setPushToken(" + org.json.JSONObject.quote(tok) + ")", null);
                }, delay);
            }
            // Hand it to the page, which saves it on the signed-in user's profile.
            runOnUiThread(() -> {
                if (web != null) web.evaluateJavascript("window.__setPushToken && window.__setPushToken(" + org.json.JSONObject.quote(tok) + ")", null);
            });
        });

        boolean debuggable = (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (debuggable) WebView.setWebContentsDebuggingEnabled(true);   // lets CI drive the WebView in debug builds only

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " DraculaChat/3");
        // A WebView wrapper must never serve a stale build: the app is a live site, so every load
        // goes to the network and the HTTP cache is only a fallback for offline.
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.clearCache(true);

        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (hasMediaPermissions()) request.grant(request.getResources());
                    else { pendingRequest = request; askMediaPermissions(); }
                });
            }

            // Choosing a file inside the app: the page asks, we open the system picker and hand
            // the chosen file back. Without this the attach button does nothing in the app.
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                try {
                    Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("*/*");
                    startActivityForResult(Intent.createChooser(pick, "اختار ملف"), REQ_FILE);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });
        web.addJavascriptInterface(new LockBridge(), "NativeLock");
        web.addJavascriptInterface(new PushBridge(), "NativePush");
        web.addJavascriptInterface(new ContactsBridge(), "NativeContacts");
        web.addJavascriptInterface(new PermBridge(), "NativePerms");
        web.addJavascriptInterface(new GalleryBridge(), "NativeGallery");

        // Ask for the whole set once, on first launch, instead of interrupting the user later
        // the first time they record a note, take a call or open their contacts.
        List<String> need = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO);
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA);
        if (checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.READ_CONTACTS);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.POST_NOTIFICATIONS);
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), 41);

        String startUrl = APP_URL;
        if (debuggable) {
            String override = getIntent().getStringExtra("url");   // debug builds only, for CI
            if (override != null && override.startsWith("https://dracula-chat.web.app/")) startUrl = override;
        }
        String shared = shareUrl(getIntent());
        if (shared != null) startUrl = shared;
        if (savedInstanceState == null) web.loadUrl(startUrl);
        else web.restoreState(savedInstanceState);

        handleCallIntent(getIntent());
        // A cold start is not automatically a lock. The delay he picked counts from the last real
        // unlock (or the last moment he left the app), so reopening inside that window goes
        // straight in, and "never" (-1) never asks at all.
        if (hasPassword() && !withinGrace()) showLock();
        else unlocked = true;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                result = new Uri[]{ data.getData() };
            }
            if (filePathCallback != null) { filePathCallback.onReceiveValue(result); filePathCallback = null; }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // ================= app lock =================

    private SharedPreferences prefs() { return getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    private static String jsonSafe(String v) {
        return v.replace("\\", "\\\\").replace("\"", "\\\"");
    }

    private static String sha(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] b = md.digest(s.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder();
            for (byte x : b) sb.append(String.format("%02x", x));
            return sb.toString();
        } catch (Exception e) { return ""; }
    }

    private boolean hasPassword() { return prefs().getString(P_HASH, null) != null; }

    private void savePassword(String pw) {
        byte[] r = new byte[16];
        new SecureRandom().nextBytes(r);
        StringBuilder salt = new StringBuilder();
        for (byte x : r) salt.append(String.format("%02x", x));
        prefs().edit().putString(P_SALT, salt.toString())
                .putString(P_HASH, sha(salt + ":" + pw)).apply();
    }

    private boolean checkPassword(String pw) {
        String salt = prefs().getString(P_SALT, "");
        return sha(salt + ":" + pw).equals(prefs().getString(P_HASH, "-"));
    }

    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density); }

    /** True while the app may stay open: inside the auto-lock window, or locking is off. */
    private boolean withinGrace() {
        long delay = lockDelayMs();
        if (delay < 0) return true;                       // "مبيقفلش لوحده"
        long last = Math.max(prefs().getLong("lastUnlockAt", 0L), prefs().getLong("lastActiveAt", 0L));
        last = Math.max(last, pausedAt);
        if (last <= 0) return false;                      // never unlocked here yet
        return (System.currentTimeMillis() - last) < delay;
    }

    private void showLock() {
        unlocked = false;
        hiddenForCall = false;
        if (lockView == null) buildLock();
        lockView.setVisibility(View.VISIBLE);
    }

    private void unlock() {
        unlocked = true;
        hiddenForCall = false;
        prefs().edit().putLong("lastUnlockAt", System.currentTimeMillis()).apply();
        if (lockView != null) lockView.setVisibility(View.GONE);
    }

    private void buildLock() {
        final boolean setup = !hasPassword();
        FrameLayout overlay = new FrameLayout(this);
        overlay.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        overlay.setBackgroundColor(0xFF0B141A);
        overlay.setClickable(true);
        overlay.setFocusable(true);

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(28), dp(28), dp(28), dp(28));
        android.widget.ScrollView sv = new android.widget.ScrollView(this);
        sv.setFillViewport(true);
        sv.addView(box, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));
        overlay.addView(sv, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        TextView title = new TextView(this);
        title.setText(setup ? "أنشئ كلمة قفل التطبيق" : "قفل التطبيق");
        title.setTextSize(26);
        title.setTextColor(0xFFFFFFFF);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView sub = new TextView(this);
        sub.setText(setup ? "كلمة القفل تحمي شاتك ومكالماتك" : "اكتب كلمة القفل أو استخدم البصمة");
        sub.setTextSize(15);
        sub.setTextColor(0xFF8696A0);
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(8); subLp.bottomMargin = dp(22);
        box.addView(sub, subLp);

        final EditText pw = new EditText(this);
        pw.setHint("كلمة القفل");
        pw.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        pw.setTextSize(20);
        pw.setTextColor(0xFFFFFFFF);
        pw.setHintTextColor(0xFF8696A0);
        pw.setBackgroundColor(0xFF2A3942);
        pw.setPadding(dp(16), dp(14), dp(16), dp(14));
        LinearLayout.LayoutParams f1 = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        f1.bottomMargin = dp(12);
        box.addView(pw, f1);

        final EditText pw2 = new EditText(this);
        if (setup) {
            pw2.setHint("تأكيد كلمة القفل");
            pw2.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            pw2.setTextSize(20);
            pw2.setTextColor(0xFFFFFFFF);
            pw2.setHintTextColor(0xFF8696A0);
            pw2.setBackgroundColor(0xFF2A3942);
            pw2.setPadding(dp(16), dp(14), dp(16), dp(14));
            LinearLayout.LayoutParams f2 = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            f2.bottomMargin = dp(12);
            box.addView(pw2, f2);
        }

        final TextView err = new TextView(this);
        err.setTextColor(0xFFFF7B7B);
        err.setTextSize(15);
        err.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams errLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        errLp.bottomMargin = dp(10);
        box.addView(err, errLp);

        final Button go = new Button(this);
        go.setText(setup ? "حفظ" : "فتح");
        go.setTextSize(19);
        go.setAllCaps(false);
        go.setTextColor(0xFF06231C);
        go.setBackgroundColor(0xFF25D366);   // solid, clearly tappable primary action
        box.addView(go, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(56)));

        final Button bio = new Button(this);
        if (!setup) {
            bio.setText("استخدم البصمة");
            bio.setTextSize(18);
            bio.setAllCaps(false);
            bio.setTextColor(0xFF25D366);
            bio.setBackgroundColor(0xFF202C33);
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, dp(56));
            blp.topMargin = dp(12);
            box.addView(bio, blp);
            bio.setVisibility(canBio() ? View.VISIBLE : View.GONE);
            bio.setOnClickListener(v -> promptBio(err));
        } else {
            bio.setVisibility(View.GONE);
        }

        go.setOnClickListener(v -> {
            String a = pw.getText().toString();
            if (setup) {
                String b = pw2.getText().toString();
                if (a.length() < 4) { err.setText("كلمة القفل ٤ حروف على الأقل"); return; }
                if (!a.equals(b)) { err.setText("الكلمتين مش زي بعض"); return; }
                savePassword(a);
                unlock();
                Toast.makeText(MainActivity.this, "تم حفظ كلمة القفل", Toast.LENGTH_SHORT).show();
            } else {
                if (checkPassword(a)) { unlock(); }
                // (no toast on a plain unlock: the app opening is the confirmation)
                else { err.setText("كلمة القفل غلط"); pw.setText(""); }
            }
        });

        lockView = overlay;
        root.addView(overlay);
    }

    private boolean canBio() {
        if (Build.VERSION.SDK_INT < 28) return false;
        try {
            android.hardware.biometrics.BiometricManager bm = getSystemService(android.hardware.biometrics.BiometricManager.class);
            return bm != null && bm.canAuthenticate(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_WEAK)
                    == android.hardware.biometrics.BiometricManager.BIOMETRIC_SUCCESS;
        } catch (Throwable t) { return false; }
    }

    private void promptBio(final TextView err) {
        if (Build.VERSION.SDK_INT < 28) return;
        try {
            BiometricPrompt bp = new BiometricPrompt.Builder(this)
                    .setTitle("دي شات")
                    .setSubtitle("افتح التطبيق بالبصمة")
                    .setNegativeButton("كلمة القفل", getMainExecutor(), (d, w) -> { })
                    .build();
            bp.authenticate(new CancellationSignal(), getMainExecutor(),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) {
                            runOnUiThread(() -> unlock());
                        }
                        @Override public void onAuthenticationError(int code, CharSequence msg) {
                            runOnUiThread(() -> { if (err != null) err.setText("البصمة مش متاحة: " + msg); });
                        }
                        @Override public void onAuthenticationFailed() { }
                    });
        } catch (Throwable t) {
            if (err != null) err.setText("البصمة مش متاحة");
        }
    }

    /** Phone contacts, read only when the page asks for them. */
    private class ContactsBridge {
        @JavascriptInterface
        public void request() {
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED) {
                    web.evaluateJavascript("window.__onContacts && window.__onContacts(true)", null);
                } else {
                    requestPermissions(new String[]{Manifest.permission.READ_CONTACTS}, 42);
                }
            });
        }

        @JavascriptInterface
        public String list() {
            org.json.JSONArray out = new org.json.JSONArray();
            if (checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) return out.toString();
            android.database.Cursor c = getContentResolver().query(
                android.provider.ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                new String[]{android.provider.ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                             android.provider.ContactsContract.CommonDataKinds.Phone.NUMBER},
                null, null, android.provider.ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " ASC");
            try {
                while (c != null && c.moveToNext() && out.length() < 2000) {
                    String name = c.getString(0);
                    String num = c.getString(1);
                    if (num == null) continue;
                    org.json.JSONObject o = new org.json.JSONObject();
                    try { o.put("name", name == null ? "" : name); o.put("phone", num); out.put(o); } catch (Exception ignored) {}
                }
            } finally { if (c != null) c.close(); }
            return out.toString();
        }
    }

    /** The FCM registration token, kept so the page can ask for it whenever it is ready. */
    private volatile String fcmToken = null;

    /** JS bridge: the page reads the push token from here; the shell never needs the page loaded first. */
    private class PushBridge {
        @JavascriptInterface
        public String getVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String getToken() { return fcmToken == null ? "" : fcmToken; }
    }

    /** JS bridge: the web app tells us when a call screen is up so the lock never blocks it. */
    /** Notifications and location can only be granted through a real Android prompt; the page
     *  cannot bring one up from JavaScript, so it asks this bridge instead and hears the answer. */
    private class PermBridge {
        @JavascriptInterface
        public String state(final String kind) {
            if ("notifications".equals(kind)) {
                if (Build.VERSION.SDK_INT < 33) return "granted";
                return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED ? "granted" : "denied";
            }
            if ("camera".equals(kind)) {
                return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED ? "granted" : "denied";
            }
            if ("mic".equals(kind)) {
                return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED ? "granted" : "denied";
            }
            if ("location".equals(kind)) {
                boolean fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
                boolean coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
                return (fine || coarse) ? "granted" : "denied";
            }
            return "unknown";
        }

        /** Android will not show a permission prompt twice once it has been refused; the only way
         *  back is the app's own settings page, and the page cannot open that by itself. */
        @JavascriptInterface
        public void openSettings() {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    i.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                } catch (Exception e) {
                    try { startActivity(new Intent(Settings.ACTION_SETTINGS)); } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void request(final String kind) {
            runOnUiThread(() -> {
                if ("notifications".equals(kind)) {
                    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
                    } else {
                        answerPerm("notifications", true);
                    }
                    return;
                }
                if ("location".equals(kind)) {
                    if (state("location").equals("granted")) { answerPerm("location", true); return; }
                    requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
                    return;
                }
            });
        }
    }

    private void answerPerm(final String kind, final boolean granted) {
        if (web == null) return;
        web.post(() -> web.evaluateJavascript("window.__onPerm && window.__onPerm(" + org.json.JSONObject.quote(kind) + "," + granted + ")", null));
    }

    private class LockBridge {
        @JavascriptInterface
        public void setLockDelay(long ms) {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putLong(P_LOCK_MS, ms).apply();
        }

        @JavascriptInterface
        public long getLockDelay() { return lockDelayMs(); }

        @JavascriptInterface
        public void setCallActive(final boolean v) {
            runOnUiThread(() -> {
                callActive = v;
                if (lockView == null) return;
                if (v) {
                    if (lockView.getVisibility() == View.VISIBLE) {
                        hiddenForCall = true;
                        lockView.setVisibility(View.GONE);
                    }
                } else if (hiddenForCall && !unlocked) {
                    hiddenForCall = false;
                    lockView.setVisibility(View.VISIBLE);
                }
            });
        }
    }

    /** JS bridge: the phone's own gallery, so the attach sheet can show every photo and video. */
    private class GalleryBridge {
        private Uri uriOf(long id, boolean video) {
            return ContentUris.withAppendedId(video
                    ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                    : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
        }

        @JavascriptInterface
        public boolean granted() {
            if (Build.VERSION.SDK_INT >= 33) {
                return checkSelfPermission("android.permission.READ_MEDIA_IMAGES") == PackageManager.PERMISSION_GRANTED
                        || checkSelfPermission("android.permission.READ_MEDIA_VIDEO") == PackageManager.PERMISSION_GRANTED;
            }
            return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void ask() {
            runOnUiThread(new Runnable() {
                public void run() {
                    if (Build.VERSION.SDK_INT >= 33) {
                        requestPermissions(new String[]{"android.permission.READ_MEDIA_IMAGES",
                                "android.permission.READ_MEDIA_VIDEO"}, 43);
                    } else {
                        requestPermissions(new String[]{Manifest.permission.READ_EXTERNAL_STORAGE}, 43);
                    }
                }
            });
        }

        /** Every image and video on the device, newest first, as JSON. */
        @JavascriptInterface
        public String list(int limit) {
            StringBuilder out = new StringBuilder("[");
            Cursor c = null;
            try {
                String[] cols = {MediaStore.Files.FileColumns._ID, MediaStore.Files.FileColumns.MEDIA_TYPE,
                        MediaStore.Files.FileColumns.MIME_TYPE, MediaStore.Files.FileColumns.DATE_ADDED,
                        MediaStore.Files.FileColumns.DISPLAY_NAME};
                String sel = MediaStore.Files.FileColumns.MEDIA_TYPE + " IN (?,?)";
                String[] args = {String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE),
                        String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO)};
                c = getContentResolver().query(MediaStore.Files.getContentUri("external"), cols, sel, args,
                        MediaStore.Files.FileColumns.DATE_ADDED + " DESC");
                int n = 0;
                while (c != null && c.moveToNext() && n < limit) {
                    long id = c.getLong(0);
                    int mt = c.getInt(1);
                    String mime = c.getString(2) == null ? "" : c.getString(2);
                    long added = c.getLong(3);
                    String name = c.getString(4) == null ? "" : c.getString(4);
                    if (n > 0) out.append(",");
                    out.append("{\"id\":").append(id)
                       .append(",\"video\":").append(mt == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO)
                       .append(",\"mime\":\"").append(jsonSafe(mime))
                       .append("\",\"name\":\"").append(jsonSafe(name))
                       .append("\",\"added\":").append(added).append("}");
                    n++;
                }
            } catch (Exception e) {
                Log.w("gallery", "list failed " + e.getMessage());
            } finally {
                if (c != null) c.close();
            }
            return out.append("]").toString();
        }

        /** A square thumbnail as a data URL, so the page never needs file access of its own. */
        @JavascriptInterface
        public String thumb(long id, boolean video, int size) {
            try {
                Bitmap bm = getContentResolver().loadThumbnail(uriOf(id, video), new Size(size, size), null);
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                bm.compress(Bitmap.CompressFormat.JPEG, 78, bo);
                return "data:image/jpeg;base64," + Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP);
            } catch (Exception e) {
                return "";
            }
        }

        /** The whole file as a data URL, for sending it as a message. */
        @JavascriptInterface
        public String data(long id, boolean video) {
            try {
                Uri u = uriOf(id, video);
                InputStream in = getContentResolver().openInputStream(u);
                if (in == null) return "";
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[64 * 1024];
                int r;
                int total = 0;
                while ((r = in.read(buf)) > 0) {
                    total += r;
                    if (total > 12 * 1024 * 1024) { in.close(); return ""; }
                    bo.write(buf, 0, r);
                }
                in.close();
                String mime = getContentResolver().getType(u);
                if (mime == null) mime = video ? "video/mp4" : "image/jpeg";
                return "data:" + mime + ";base64," + Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP);
            } catch (Exception e) {
                return "";
            }
        }
    }

    // ================= lifecycle =================

    private boolean hasMediaPermissions() {
        return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean stateLocationGranted(int[] results) {
        boolean fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (fine || coarse) return true;
        if (results != null) {
            for (int r : results) if (r == PackageManager.PERMISSION_GRANTED) return true;
        }
        return false;
    }

    private void askMediaPermissions() {
        requestPermissions(new String[]{
                Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA}, REQ_MEDIA);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_NOTIFY) {
            boolean ok = Build.VERSION.SDK_INT < 33
                    || (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED);
            answerPerm("notifications", ok);
        }
        if (code == REQ_LOCATION) {
            boolean ok = stateLocationGranted(results);
            answerPerm("location", ok);
        }
        if (code == 43) {
            boolean ok = false;
            for (int r : results) if (r == PackageManager.PERMISSION_GRANTED) ok = true;
            web.evaluateJavascript("window.__onGalleryPerm && window.__onGalleryPerm(" + ok + ")", null);
        }
        if (code == 42) {
            boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            web.evaluateJavascript("window.__onContacts && window.__onContacts(" + ok + ")", null);
        }
        if (code == REQ_MEDIA && pendingRequest != null) {
            if (hasMediaPermissions()) pendingRequest.grant(pendingRequest.getResources());
            else pendingRequest.deny();
            pendingRequest = null;
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    /** A tapped incoming-call notification opens straight into that call. */
    private void handleCallIntent(Intent intent) {
        if (intent == null || !intent.getBooleanExtra("openCall", false)) return;
        final String id = intent.getStringExtra("callId") == null ? "" : intent.getStringExtra("callId");
        web.postDelayed(() -> {
            if (web != null) web.evaluateJavascript("window.__openCall && window.__openCall(" + org.json.JSONObject.quote(id) + ")", null);
        }, 4000);
    }

    /* مشاركة من تطبيق تاني: بنحوّلها لصفحة المشاركة في الويب، وهي اللي تفتح اختيار المحادثة */
    private String shareUrl(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return null;
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String title = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (text == null && title == null) return null;
        try {
            StringBuilder u = new StringBuilder("https://dracula-chat.web.app/share.html?");
            if (title != null) u.append("title=").append(java.net.URLEncoder.encode(title, "UTF-8")).append("&");
            u.append("text=").append(java.net.URLEncoder.encode(text == null ? "" : text, "UTF-8"));
            return u.toString();
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleCallIntent(intent);
        String share = shareUrl(intent);
        if (share != null && web != null) web.loadUrl(share);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        super.onPause();
        pausedAt = System.currentTimeMillis();
        // Persisted, because a process killed from recents never comes back to say goodbye.
        prefs().edit().putLong("lastActiveAt", pausedAt).apply();
        web.evaluateJavascript("window.dchatOnPause&&window.dchatOnPause()", null);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.evaluateJavascript("window.dchatOnResume&&window.dchatOnResume()", null);
        // Coming back after a long break reloads the live page, so a build that shipped while the
        // app sat in the background is picked up instead of the copy still in memory.
        long away = System.currentTimeMillis() - prefs().getLong("lastActiveAt", 0L);
        if (away > 30L * 60L * 1000L) { try { web.reload(); } catch (Throwable ignored) {} }
        // Coming back inside the window must not re-prompt, and must not push the window forward:
        // only a real unlock writes lastUnlockAt.
        if (!hasPassword()) { unlocked = true; return; }
        if (withinGrace()) {
            unlocked = true;
            if (lockView != null && !callActive && !hiddenForCall) lockView.setVisibility(View.GONE);
        } else if (!callActive) {
            showLock();
        }
    }

    /** Android 13+ needs the user to allow notifications; asked once, on first launch. */
    private void askNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 9);
        }
    }
}
