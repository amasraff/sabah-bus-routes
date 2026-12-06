package io.github.amasraff.sabahbusroutes;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.app.PendingIntent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * The whole app: a full-screen WebView that shows the Sabah Bus Routes website.
 * The website keeps its own offline copy (service worker), so this file only adds what a web page can't do:
 * a Reset button that works even when the page won't load, a Stable / Beta switch, and saving downloads.
 */
public class MainActivity extends Activity {

    private static final String SITE_HOST = "amasraff.github.io";
    private static final String SITE_PATH = "/sabah-bus-routes/";
    private static final String STABLE_URL = "https://" + SITE_HOST + SITE_PATH;
    private static final String BETA_URL = STABLE_URL + "beta/";

    private static final String RELEASE_API = "https://api.github.com/repos/amasraff/sabah-bus-routes/releases/latest";
    private static final String ACTION_INSTALL_STATUS = "io.github.amasraff.sabahbusroutes.INSTALL_STATUS";
    private static final long DAY_MS = 24L * 60 * 60 * 1000;

    private static final int REQ_LOCATION = 1;
    private static final int REQ_STORAGE = 2;

    private WebView webView;
    private SharedPreferences prefs;

    private GeolocationPermissions.Callback pendingGeoCallback;
    private String pendingGeoOrigin;
    private Runnable pendingAfterStorage;

    // ---------------------------------------------------------------- setup

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("app", MODE_PRIVATE);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setBuiltInZoomControls(false);
        s.setUserAgentString(s.getUserAgentString() + " SabahBusRoutesApp/" + versionName());

        webView.addJavascriptInterface(new Bridge(), "AndroidApp");
        webView.setWebViewClient(new SiteClient());
        webView.setWebChromeClient(new SiteChrome());
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) ->
                downloadFromUrl(url, contentDisposition, mimeType));

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(siteUrl());
            handleInstallStatus(getIntent());
        }

        // Once a day, quietly look for a newer app version
        long now = System.currentTimeMillis();
        if (now - prefs.getLong("lastUpdateCheck", 0) > DAY_MS) {
            prefs.edit().putLong("lastUpdateCheck", now).apply();
            checkForUpdate(false);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleInstallStatus(intent);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    private boolean isBeta() {
        return "beta".equals(prefs.getString("channel", "stable"));
    }

    private String siteUrl() {
        return isBeta() ? BETA_URL : STABLE_URL;
    }

    private String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    // ---------------------------------------------------------------- menu

    /** The website shows a small menu button in its header (inside this app only) that calls this. */
    private void showMenu() {
        final String[] items = {
                "Reload",
                isBeta() ? "Switch to Stable (now: Beta)" : "Switch to Beta (now: Stable)",
                "Reset saved data",
                "Check for app update",
                "About"
        };
        new AlertDialog.Builder(this)
                .setItems(items, (d, which) -> {
                    switch (which) {
                        case 0: webView.loadUrl(siteUrl()); break;
                        case 1: switchChannel(); break;
                        case 2: confirmReset(); break;
                        case 3: checkForUpdate(true); break;
                        default: showAbout();
                    }
                })
                .show();
    }

    private void switchChannel() {
        final boolean toBeta = !isBeta();
        String msg = toBeta
                ? "Beta is the version being worked on. It may have bugs, and may not exist at the moment. Each version keeps its own saved data."
                : "Go back to the stable version?";
        new AlertDialog.Builder(this)
                .setTitle(toBeta ? "Switch to Beta?" : "Switch to Stable?")
                .setMessage(msg)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Switch", (d, w) -> {
                    prefs.edit().putString("channel", toBeta ? "beta" : "stable").apply();
                    webView.loadUrl(siteUrl());
                })
                .show();
    }

    private void confirmReset() {
        new AlertDialog.Builder(this)
                .setTitle("Reset saved data?")
                .setMessage("This deletes the routes and maps saved on this phone for offline use, then reloads the site. You can save them again when you have internet.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Reset", (d, w) -> resetData())
                .show();
    }

    private void resetData() {
        webView.stopLoading();
        webView.clearCache(true);
        webView.clearHistory();
        WebStorage.getInstance().deleteAllData();
        CookieManager.getInstance().removeAllCookies(null);
        CookieManager.getInstance().flush();
        // The site's own reset address also clears its service worker and saved copies
        webView.loadUrl(siteUrl() + "?reset-offline=1");
        Toast.makeText(this, "Saved data deleted", Toast.LENGTH_SHORT).show();
    }

    private void showAbout() {
        new AlertDialog.Builder(this)
                .setTitle("Sabah Bus Routes")
                .setMessage("App version " + versionName() + "\nChannel: " + (isBeta() ? "Beta" : "Stable")
                        + "\n\nThis app shows " + siteUrl() + ". Routes are community-made and may differ from the real ones.")
                .setPositiveButton("OK", null)
                .show();
    }

    // ---------------------------------------------------------------- app updates

    private long installedVersionCode() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    private void toast(final String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show());
    }

    private static String readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toString("UTF-8");
    }

    /** Looks at the newest release on GitHub. The release number is the app's version code. */
    private void checkForUpdate(final boolean manual) {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(RELEASE_API).openConnection();
                c.setConnectTimeout(10000);
                c.setReadTimeout(15000);
                c.setRequestProperty("Accept", "application/vnd.github+json");
                if (c.getResponseCode() != 200) throw new Exception("GitHub answered " + c.getResponseCode());
                JSONObject release = new JSONObject(readAll(c.getInputStream()));
                final String tag = release.getString("tag_name");
                final long latest = Long.parseLong(tag.substring(tag.lastIndexOf('.') + 1));
                String apkUrl = null;
                JSONArray assets = release.getJSONArray("assets");
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject a = assets.getJSONObject(i);
                    if (a.getString("name").endsWith(".apk")) apkUrl = a.getString("browser_download_url");
                }
                if (apkUrl == null) throw new Exception("the release has no app file");
                final String url = apkUrl;

                if (latest > installedVersionCode()) {
                    if (!manual && prefs.getLong("skippedUpdate", 0) == latest) return;
                    runOnUiThread(() -> askToUpdate(tag, latest, url));
                } else if (manual) {
                    toast("You have the newest version");
                }
            } catch (Exception e) {
                if (manual) toast("Could not check for updates: " + e.getMessage());
            }
        }).start();
    }

    private void askToUpdate(String tag, final long latest, final String url) {
        new AlertDialog.Builder(this)
                .setTitle("New app version")
                .setMessage("Version " + tag.replace("app-v", "") + " is available. It downloads in the app, then Android asks you to tap Install.")
                .setNegativeButton("Later", (d, w) -> prefs.edit().putLong("skippedUpdate", latest).apply())
                .setPositiveButton("Update", (d, w) -> downloadAndInstall(url))
                .show();
    }

    private void downloadAndInstall(final String url) {
        toast("Downloading the update…");
        new Thread(() -> {
            PackageInstaller installer = getPackageManager().getPackageInstaller();
            PackageInstaller.Session session = null;
            try {
                PackageInstaller.SessionParams params =
                        new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(getPackageName());
                int id = installer.createSession(params);
                session = installer.openSession(id);

                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                if (c.getResponseCode() != 200) throw new Exception("download failed (" + c.getResponseCode() + ")");
                try (InputStream in = c.getInputStream(); OutputStream out = session.openWrite("update.apk", 0, -1)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    session.fsync(out);
                }

                Intent back = new Intent(this, MainActivity.class)
                        .setAction(ACTION_INSTALL_STATUS)
                        .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                session.commit(PendingIntent.getActivity(this, id, back, flags).getIntentSender());
            } catch (Exception e) {
                if (session != null) session.abandon();
                toast("Update failed: " + e.getMessage());
            } finally {
                if (session != null) session.close();
            }
        }).start();
    }

    /** Android reports back here: first "needs the user's tap", then success or a problem. */
    @SuppressWarnings("deprecation")
    private void handleInstallStatus(Intent intent) {
        if (intent == null || !ACTION_INSTALL_STATUS.equals(intent.getAction())) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) startActivity(confirm);
        } else if (status != PackageInstaller.STATUS_SUCCESS) {
            String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            String hint = message != null && message.contains("INCOMPATIBLE")
                    ? " The installed app was signed with a different key: uninstall it, then install the new one." : "";
            toast("Update not installed: " + message + hint);
        }
    }

    // ---------------------------------------------------------------- web view

    private boolean isSite(Uri uri) {
        return uri != null
                && "https".equals(uri.getScheme())
                && SITE_HOST.equalsIgnoreCase(uri.getHost())
                && uri.getPath() != null
                && (uri.getPath() + "/").startsWith(SITE_PATH);
    }

    private void showProblem(WebView view, String title, String detail) {
        String html = "<html><head><meta name='viewport' content='width=device-width, initial-scale=1'></head>"
                + "<body style='font-family:sans-serif;padding:24px;color:#222'>"
                + "<h2>" + title + "</h2><p>" + detail + "</p>"
                + "<p><a href='" + siteUrl() + "'>Try again</a></p>"
                + "<p><a href='app-menu://open'>Menu (reset saved data, switch version)</a></p></body></html>";
        view.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
    }

    private class SiteClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isSite(uri)) return false;
            if ("app-menu".equals(uri.getScheme())) {
                showMenu();
                return true;
            }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception e) {
                Toast.makeText(MainActivity.this, "No app can open this link", Toast.LENGTH_SHORT).show();
            }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && isSite(request.getUrl())) {
                showProblem(view, "No connection",
                        "The site is not saved on this phone yet. Open the app once with internet, then use "
                                + "\"Save for offline\" on the routes you need.");
            }
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && isSite(request.getUrl()) && response.getStatusCode() >= 400) {
                showProblem(view, "Page not available (" + response.getStatusCode() + ")",
                        isBeta()
                                ? "The Beta site may not exist at the moment. Use the menu to switch back to Stable."
                                : "The site could not be loaded. Try again in a moment.");
            }
        }
    }

    private class SiteChrome extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                callback.invoke(origin, true, false);
                return;
            }
            pendingGeoOrigin = origin;
            pendingGeoCallback = callback;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        boolean granted = false;
        for (int r : grantResults) if (r == PackageManager.PERMISSION_GRANTED) granted = true;
        if (requestCode == REQ_LOCATION && pendingGeoCallback != null) {
            pendingGeoCallback.invoke(pendingGeoOrigin, granted, false);
            pendingGeoCallback = null;
            pendingGeoOrigin = null;
        } else if (requestCode == REQ_STORAGE) {
            Runnable run = pendingAfterStorage;
            pendingAfterStorage = null;
            if (granted && run != null) run.run();
            else Toast.makeText(this, "Allow storage access to save files", Toast.LENGTH_LONG).show();
        }
    }

    // ---------------------------------------------------------------- saving files

    /** Android 9 and older need a permission to write to Downloads; newer versions don't. */
    private void withStorageAccess(Runnable action) {
        if (Build.VERSION.SDK_INT >= 29
                || checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
            action.run();
        } else {
            pendingAfterStorage = action;
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
        }
    }

    private void downloadFromUrl(final String url, final String contentDisposition, final String mimeType) {
        if (!url.startsWith("http")) {
            Toast.makeText(this, "This download is not supported", Toast.LENGTH_SHORT).show();
            return;
        }
        withStorageAccess(() -> {
            try {
                String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                if (mimeType != null) req.setMimeType(mimeType);
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(req);
                Toast.makeText(this, "Downloading " + name, Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                Toast.makeText(this, "Could not download: " + e.getMessage(), Toast.LENGTH_LONG).show();
            }
        });
    }

    private void saveBytes(final String name, final String mime, final byte[] data) {
        withStorageAccess(() -> new Thread(() -> {
            String message;
            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    v.put(MediaStore.Downloads.MIME_TYPE, mime);
                    v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new Exception("could not create the file");
                    try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                        out.write(data);
                    }
                } else {
                    File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                    //noinspection ResultOfMethodCallIgnored
                    dir.mkdirs();
                    try (FileOutputStream out = new FileOutputStream(new File(dir, name))) {
                        out.write(data);
                    }
                }
                message = "Saved " + name + " to Downloads";
            } catch (Exception e) {
                message = "Could not save: " + e.getMessage();
            }
            final String shown = message;
            runOnUiThread(() -> Toast.makeText(this, shown, Toast.LENGTH_LONG).show());
        }).start());
    }

    /** What the website calls to save a file it made itself (for example the GPX zip). */
    private class Bridge {
        @JavascriptInterface
        public boolean available() {
            return true;
        }

        @JavascriptInterface
        public void showMenu() {
            runOnUiThread(MainActivity.this::showMenu);
        }

        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            String safeName = name == null ? "download" : name.replaceAll("[^A-Za-z0-9._-]", "_");
            final byte[] data = Base64.decode(base64, Base64.DEFAULT);
            final String type = mime == null ? "application/octet-stream" : mime;
            final String fileName = safeName;
            runOnUiThread(() -> saveBytes(fileName, type, data));   // permission prompts must run on the main thread
        }
    }
}
