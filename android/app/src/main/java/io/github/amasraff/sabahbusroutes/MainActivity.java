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
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.graphics.Color;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ServiceWorkerController;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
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
        FrameLayout root = new FrameLayout(this);
        root.addView(webView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        buildPanel();
        root.addView(panel, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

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

        offlineMode = prefs.getBoolean("offline", false);
        applyNetworkMode();

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            loadFresh();
            if (offlineMode) toast("Offline mode is on: only saved routes and maps are used");
            else if (!isOnline()) toast("No internet: showing the saved copy");
            handleInstallStatus(getIntent());
        }

        // Once a day, quietly look for a newer app version
        long now = System.currentTimeMillis();
        if (!offlineMode && now - prefs.getLong("lastUpdateCheck", 0) > DAY_MS) {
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
        if (panel.getVisibility() == View.VISIBLE) {
            if (aboutOpen) showMenu(); else closePanel();
        } else if (menuBase >= 0) {
            leaveMenuPage();
        } else if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    // A site page opened from the ⋮ menu (Offline resources, Appearance, ...): Back returns to the menu, not to the main screen.
    private int menuBase = -1;   // history position when the page was opened from the menu, -1 when not

    private void openMenuPage(String path) {
        menuBase = webView.copyBackForwardList().getCurrentIndex();
        closePanel();
        webView.loadUrl(siteUrl() + path);
    }

    private void leaveMenuPage() {
        int base = menuBase;
        int cur = webView.copyBackForwardList().getCurrentIndex();
        if (cur > base + 1 && webView.canGoBack()) { webView.goBack(); return; }   // moved on inside the site pages
        menuBase = -1;
        if (cur > base && webView.canGoBack()) webView.goBack();
        showMenu();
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

    // ---------------------------------------------------------------- offline mode

    private boolean offlineMode;

    private boolean isOnline() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            Network n = cm.getActiveNetwork();
            NetworkCapabilities c = n == null ? null : cm.getNetworkCapabilities(n);
            return c != null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return true;   // can't tell: assume yes and let the real request fail if it must
        }
    }

    /** Offline mode: nothing is fetched from the internet by the page or by its service worker; only saved copies are used. */
    private void applyNetworkMode() {
        webView.getSettings().setBlockNetworkLoads(offlineMode);
        ServiceWorkerController.getInstance().getServiceWorkerWebSettings().setBlockNetworkLoads(offlineMode);
        webView.setNetworkAvailable(!offlineMode && isOnline());   // the page's navigator.onLine follows this
    }

    private void setCacheMode(int mode) {
        webView.getSettings().setCacheMode(mode);
        ServiceWorkerController.getInstance().getServiceWorkerWebSettings().setCacheMode(mode);
    }

    /** Loads the site; with internet (and Offline mode off) it ignores the phone's old cached copies so changes show up. */
    private void loadFresh() {
        if (!offlineMode && isOnline()) {
            webView.clearCache(false);   // the browser cache only; the routes and maps you saved are not touched
            setCacheMode(WebSettings.LOAD_NO_CACHE);
        }
        if (menuBase >= 0 && panel.getVisibility() != View.VISIBLE) webView.reload();   // on a page opened from the menu: stay on it
        else webView.loadUrl(siteUrl());
    }

    /** Turning it on first lets the page check what is saved (and maybe ask); turning it off is immediate. */
    private void toggleOfflineMode() {
        if (offlineMode) {
            setOfflineMode(false);
            if (panel.getVisibility() == View.VISIBLE) refreshOpenPanel();   // stay where you were (Menu or About)
            return;
        }
        if (panel.getVisibility() == View.VISIBLE) {   // from a menu screen: ask here, stay on this screen
            webView.evaluateJavascript(
                    "(window.offlineSaver&&window.offlineSaver.checkForApp)?(window.offlineSaver.checkForApp(),'ok'):'no'",
                    value -> { if (value == null || !value.contains("ok")) turnOnFromPanel(); });
            return;
        }
        closePanel();
        webView.evaluateJavascript(
                "(window.offlineSaver&&window.offlineSaver.requestOffline)?(window.offlineSaver.requestOffline(),'ok'):'no'",
                value -> { if (value == null || !value.contains("ok")) setOfflineMode(true); });
    }

    private void turnOnFromPanel() {
        setOfflineMode(true);
        if (panel.getVisibility() == View.VISIBLE) refreshOpenPanel();
    }

    /** The page found things that are not saved: ask here, on top of the menu screen. */
    private void askAboutMissing(String json) {
        final StringBuilder list = new StringBuilder();
        final JSONArray keys = new JSONArray();
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                keys.put(o.getString("key"));
                list.append("\n\u2022 ").append(o.getString("label"));
            }
        } catch (Exception e) {
            turnOnFromPanel();
            return;
        }
        if (keys.length() == 0) { turnOnFromPanel(); return; }
        final String ackJs = "window.offlineSaver&&window.offlineSaver.ackKeys&&window.offlineSaver.ackKeys(" + keys + ")";
        new AlertDialog.Builder(this)
                .setTitle("Not saved on this phone yet")
                .setMessage("These are not available offline yet, so those parts will not work in Offline mode:" + list)
                .setNeutralButton("Cancel", null)
                .setNegativeButton("Continue anyway", (d, w) -> {
                    webView.evaluateJavascript(ackJs, null);
                    turnOnFromPanel();
                })
                .setPositiveButton("Download", (d, w) -> openMenuPage("offline.html"))
                .show();
    }

    private void setOfflineMode(boolean on) {
        offlineMode = on;
        prefs.edit().putBoolean("offline", on).apply();
        applyNetworkMode();
        if (panel.getVisibility() != View.VISIBLE) closePanel();   // a menu screen stays open: its switch just changes
        toast(on ? "Offline mode on: only saved routes and maps are used" : "Offline mode off: refreshing the site");
        loadFresh();
    }

    private String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    // ---------------------------------------------------------------- menu and About screens

    private static final int BLUE = 0xFF1B4F8A;
    private static final String REPO_URL = "https://github.com/amasraff/sabah-bus-routes";

    private LinearLayout panel;
    private LinearLayout panelBody;
    private TextView panelTitle;
    private boolean aboutOpen;
    private TextView aboutStatus;
    private Button aboutUpdateBtn;
    private String updateStatus = "Not checked yet.";
    private String updateTag;
    private String updateUrl;

    // Dark look when the phone is in dark mode (read each time a screen is built, so a change in settings shows next time)
    private boolean dark() {
        String choice = prefs.getString("theme", "auto");   // set on the site's Appearance page (Automatic, Light or Dark)
        if ("dark".equals(choice)) return true;
        if ("light".equals(choice)) return false;
        return (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
    }
    private int panelColor() { return dark() ? 0xFF10141C : Color.WHITE; }
    private int ink() { return dark() ? 0xFFE6EAF2 : 0xFF222222; }
    private int inkSoft() { return dark() ? 0xFF9AA7BD : 0xFF666666; }
    private int lineColor() { return dark() ? 0xFF2E384D : 0xFFE3E3E3; }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private TextView label(String text, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(t.getTypeface(), android.graphics.Typeface.BOLD);
        return t;
    }

    /** The full-screen panel that sits on top of the website: a blue bar with a back arrow, then a scrolling body. */
    private void buildPanel() {
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(panelColor());
        panel.setClickable(true);   // taps must not reach the page underneath
        panel.setVisibility(View.GONE);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(BLUE);
        TextView back = label("\u2190", 24, Color.WHITE, false);
        back.setPadding(dp(16), dp(12), dp(16), dp(12));
        back.setOnClickListener(v -> onBackPressed());
        panelTitle = label("", 19, Color.WHITE, true);
        bar.addView(back);
        bar.addView(panelTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        // Offline mode switch that stays in every menu screen (Menu, About)
        offlinePill = label("", 13, Color.WHITE, true);
        offlinePill.setPadding(dp(12), dp(6), dp(12), dp(6));
        offlinePill.setOnClickListener(v -> toggleOfflineMode());
        LinearLayout.LayoutParams pillLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pillLp.setMargins(dp(4), 0, dp(12), 0);
        bar.addView(offlinePill, pillLp);

        ScrollView scroll = new ScrollView(this);
        panelBody = new LinearLayout(this);
        panelBody.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(panelBody, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        panel.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        panel.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
    }

    private TextView offlinePill;

    /** The Offline mode switch in the panel bar: amber when on, outlined when off. */
    private void updateOfflinePill() {
        if (offlinePill == null) return;
        android.graphics.drawable.GradientDrawable g = new android.graphics.drawable.GradientDrawable();
        g.setCornerRadius(dp(16));
        if (offlineMode) {
            g.setColor(0xFFF59E0B);
            offlinePill.setTextColor(0xFF1F2937);
            offlinePill.setText("Offline mode: ON");
        } else {
            g.setColor(0x33FFFFFF);
            g.setStroke(dp(1), 0xB3FFFFFF);
            offlinePill.setTextColor(Color.WHITE);
            offlinePill.setText("Offline mode: OFF");
        }
        offlinePill.setBackground(g);
    }

    private void openPanel(String title) {
        updateOfflinePill();
        panelTitle.setText(title);
        panelBody.removeAllViews();
        panel.setBackgroundColor(panelColor());
        panel.setVisibility(View.VISIBLE);
    }

    private void closePanel() {
        panel.setVisibility(View.GONE);
        aboutOpen = false;
        aboutStatus = null;
        aboutUpdateBtn = null;
    }

    private void addRow(String title, String subtitle, final Runnable action) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        row.setPadding(dp(20), dp(14), dp(20), dp(14));
        TypedValue tv = new TypedValue();
        if (getTheme().resolveAttribute(android.R.attr.selectableItemBackground, tv, true)) {
            row.setBackgroundResource(tv.resourceId);
        }
        row.addView(label(title, 17, ink(), false));
        if (subtitle != null) row.addView(label(subtitle, 13, inkSoft(), false));
        row.setOnClickListener(v -> action.run());
        panelBody.addView(row, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        View line = new View(this);
        line.setBackgroundColor(lineColor());
        panelBody.addView(line, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1));
    }

    private void addText(TextView t) {
        t.setPadding(dp(20), dp(8), dp(20), dp(8));
        panelBody.addView(t, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    private Button addButton(String text, View.OnClickListener click) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);                  // solid blue, readable in light and dark (not the theme's pale grey)
        b.setBackgroundColor(0xFF2563A8);
        b.setOnClickListener(click);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(dp(20), dp(8), dp(20), dp(0));
        panelBody.addView(b, lp);
        return b;
    }

    /** The website shows a small menu button in its header (inside this app only) that calls this. */
    /** Draws the screen that is open again (after the Offline mode switch changed). */
    private void refreshOpenPanel() {
        if (aboutOpen) showAbout(); else showMenu();
    }

    private void showMenu() {
        aboutOpen = false;
        aboutStatus = null;
        aboutUpdateBtn = null;
        openPanel("Menu");
        addRow("Reload site", "Open the home page again", () -> {
            closePanel();
            menuBase = -1;
            loadFresh();
        });
        addRow(offlineMode ? "Offline mode: On" : "Offline mode: Off",
                offlineMode ? "No internet is used. Tap to turn off."
                        : "Tap to turn on: use only what is saved on this phone",
                this::toggleOfflineMode);
        addRow("Offline resources", "Download maps and routes for use without internet", () -> openMenuPage("offline.html"));
        addRow("Appearance", "Dark or light screen, and the map look", () -> openMenuPage("appearance.html"));
        addRow("Support this project", "Optional donation QR", () -> openMenuPage("support.html"));
        addRow("Contribute a route", "Add or correct a route on GitHub (opens the browser)", () -> {
            if (offlineMode) { toast("Offline mode is on. Turn it off to open this."); return; }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(REPO_URL + "/issues/new/choose")));
            } catch (Exception e) {
                toast("No app can open this link");
            }
        });
        addRow("Credits and notes", "Route status, notes, credits and licence", () -> openMenuPage("about.html"));
        addRow("Fix problems", "Refresh the app files, or delete saved data", () -> openMenuPage("troubleshoot.html"));
        addRow(isBeta() ? "Site version: Beta" : "Site version: Stable",
                "Tap to switch to " + (isBeta() ? "Stable" : "Beta"), this::switchChannel);
        addRow("Reset saved data", "Use this if the site will not load or looks wrong", this::confirmReset);
        addRow("About and app updates",
                "App version " + versionName() + (updateUrl != null ? "  \u2022  update available" : ""), this::showAbout);
    }

    private void showAbout() {
        aboutOpen = true;
        openPanel("About");
        addText(label("Sabah Bus Routes", 24, ink(), true));
        addText(label("App version " + versionName() + " (build " + installedVersionCode() + ")  \u2022  "
                + (isBeta() ? "Beta" : "Stable") + " site", 14, inkSoft(), false));
        addText(label("A community guide to bus routes in Kota Kinabalu. This app shows the website and keeps the "
                + "routes you save for offline use. Routes are made by volunteers and may differ from the real ones.",
                15, ink(), false));
        addRow("Project page on GitHub", REPO_URL, () -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(REPO_URL)));
            } catch (Exception e) {
                toast("No app can open this link");
            }
        });
        aboutStatus = label(updateStatus, 15, ink(), false);
        addText(aboutStatus);
        aboutUpdateBtn = addButton("Update now", v -> {
            if (updateUrl != null) downloadAndInstall(updateUrl);
        });
        addButton("Check for updates", v -> checkForUpdate(true));
        refreshAbout();
    }

    private void refreshAbout() {
        if (!aboutOpen || aboutStatus == null) return;
        aboutStatus.setText(updateStatus);
        aboutUpdateBtn.setVisibility(updateUrl != null ? View.VISIBLE : View.GONE);
        if (updateTag != null) aboutUpdateBtn.setText("Update to " + updateTag.replace("app-v", ""));
    }

    private void switchChannel() {
        if (offlineMode) { toast("Turn off Offline mode first: the other version has to be loaded from the internet"); return; }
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
                    closePanel();
                    menuBase = -1;
                    loadFresh();
                })
                .show();
    }

    private void confirmReset() {
        if (offlineMode) { toast("Turn off Offline mode first: the site has to be loaded again after a reset"); return; }
        new AlertDialog.Builder(this)
                .setTitle("Reset saved data?")
                .setMessage("This deletes the routes and maps saved on this phone for offline use, then reloads the site. You can save them again when you have internet.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Reset", (d, w) -> resetData())
                .show();
    }

    private void resetData() {
        closePanel();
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
        // The daily check stays quiet in Offline mode; tapping "Check for updates" always works (it only reads a few KB)
        if (offlineMode && !manual) return;
        if (manual) {
            updateStatus = "Checking\u2026";
            refreshAbout();
        }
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
                final boolean newer = latest > installedVersionCode();

                runOnUiThread(() -> {
                    if (newer) {
                        updateTag = tag;
                        updateUrl = url;
                        updateStatus = "A new version (" + tag.replace("app-v", "") + ") is available.";
                        showUpdateDot();
                    } else {
                        updateUrl = null;
                        updateStatus = "You have the newest version.";
                        showUpdateDot();
                    }
                    refreshAbout();
                });
            } catch (final Exception e) {
                if (manual) runOnUiThread(() -> {
                    updateStatus = "Could not check for updates: " + e.getMessage();
                    refreshAbout();
                });
            }
        }).start();
    }

    /** Tells the page whether to show the small dot on its menu button (no popup: the dot is the only signal). */
    private void showUpdateDot() {
        if (webView == null) return;
        webView.evaluateJavascript("(window.offlineSaver&&window.offlineSaver.setUpdateDot)?(window.offlineSaver.setUpdateDot("
                + (updateUrl != null) + "),'ok'):'no'", null);
    }

    private void downloadAndInstall(final String url) {
        if (!offlineMode) { doDownloadAndInstall(url); return; }
        // Offline mode is on: ask before using the internet for this one download (Offline mode itself stays on)
        new AlertDialog.Builder(this)
                .setTitle("Offline mode is on")
                .setMessage("Download the update anyway? It is about 50 KB and Offline mode stays on.")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Download", (d, w) -> doDownloadAndInstall(url))
                .show();
    }

    private void doDownloadAndInstall(final String url) {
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
        String html = "<html><head><meta name='viewport' content='width=device-width, initial-scale=1'><style>a{color:#5b9bea}</style></head>"
                + "<body style='font-family:sans-serif;padding:24px;background:" + (dark() ? "#10141c" : "#fff") + ";color:" + (dark() ? "#e6eaf2" : "#222") + "'>"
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
            String scheme = uri.getScheme();
            boolean web = "http".equals(scheme) || "https".equals(scheme);
            if (web && offlineMode) {
                toast("Offline mode is on. Turn it off in the menu to open this link.");
                return true;
            }
            if (web && !isOnline()) {
                toast("No internet connection. This link needs internet.");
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
        public void onPageFinished(WebView view, String url) {
            setCacheMode(WebSettings.LOAD_DEFAULT);   // the one-off fresh load is done
            showUpdateDot();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && isSite(request.getUrl())) {
                showProblem(view, offlineMode ? "Offline mode is on" : "No connection",
                        offlineMode
                                ? "This page is not saved on this phone. Turn off Offline mode in the menu and open it with internet."
                                : "The site is not saved on this phone yet. Open the app once with internet, then use "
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
        if (offlineMode) { toast("Offline mode is on. Turn it off in the menu to download this."); return; }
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
        public boolean offlineMode() {
            return offlineMode;
        }

        @JavascriptInterface
        public boolean backToMenu() {
            if (menuBase < 0) return false;
            runOnUiThread(MainActivity.this::leaveMenuPage);
            return true;
        }

        @JavascriptInterface
        public void setTheme(final String choice) {
            final String c = "dark".equals(choice) || "light".equals(choice) ? choice : "auto";
            prefs.edit().putString("theme", c).apply();
        }

        @JavascriptInterface
        public boolean updateAvailable() {
            return updateUrl != null;
        }

        @JavascriptInterface
        public void offlineCheckResult(final String json) {
            runOnUiThread(() -> MainActivity.this.askAboutMissing(json));
        }

        @JavascriptInterface
        public void setOfflineMode(final boolean on) {
            runOnUiThread(() -> MainActivity.this.setOfflineMode(on));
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
